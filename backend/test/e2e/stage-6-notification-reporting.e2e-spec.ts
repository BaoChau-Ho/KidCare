import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { DataSource } from "typeorm";
import { ChildParent } from "../../src/children/child-parent.entity";
import { Child } from "../../src/children/child.entity";
import { ClassTeacher } from "../../src/classes/class-teacher.entity";
import { Classroom } from "../../src/classes/class.entity";
import { DomainEventPublisher } from "../../src/common/domain-events/domain-event.publisher";
import { addDays, todayInSchool } from "../../src/common/school-time";
import { User } from "../../src/users/user.entity";
import { api, createTestApp, resetDatabase, seedWorld } from "../helpers/test-app";
import type { World } from "../helpers/test-app";
import { controllerMentions, describeWhen, openApiMatcher } from "./helpers/spec-first";

// Giai đoạn 6 — thông báo (UC-13, UC-14) và báo cáo (UC-15). Viết theo hợp đồng trong docs/02-design/openapi.yaml.
// Gọi API qua HTTP; chỉ đọc/ghi thẳng database để dựng dữ liệu nền (thông báo có sẵn, điểm danh ngày cũ).
//
// Mỗi nhóm tự bỏ qua cho tới khi src/ có code tương ứng:
//   - UC-14 inbox: controller "notifications" (ĐÃ CÓ, nên nhóm này chạy ngay).
//   - UC-13 broadcast: controller có route "broadcast".
//   - UC-15 báo cáo: controller "reports".
// Muốn chạy thử trước (để thấy test đỏ) thì đặt STAGE6_E2E=1.
//
// Các điểm hợp đồng chưa nói rõ, test chọn theo mock frontend (frontend/src/services/mock/) và UC:
//   - Tỷ lệ chuyên cần = bản ghi không phải ABSENT / tổng bản ghi điểm danh trong khoảng ngày.
//   - totalChildren, childCount, số trẻ dị ứng/bệnh nền chỉ tính trẻ đang học (ACTIVE).
//   - Broadcast chỉ gửi phụ huynh của trẻ ACTIVE; gửi cả classId lẫn childIds là sai hợp đồng (oneOf) → 400.
//
// Chỉ đối chiếu schema cho phản hồi thành công. Body lỗi hiện là { code, message }, chưa có statusCode như ApiError
// trong openapi.yaml (backend không có exception filter chung), nên test lỗi chỉ kiểm tra mã HTTP.

const INBOX = controllerMentions(/["'`/]notifications\b/);
const BROADCAST = controllerMentions(/broadcast/);
const REPORTS = controllerMentions(/["'`/]reports\b/);

type Json = Record<string, any>;
type Who = "manager" | "teacherA" | "teacherB" | "parentA" | "parentB" | "medical" | "admin";
const ROLES_EXCEPT_MANAGER = ["teacherA", "parentA", "medical", "admin"] as const;

// Chuỗi đánh dấu: không được xuất hiện trong báo cáo tổng hợp (UC-15: không lộ dữ liệu sức khỏe cá nhân).
const ALLERGEN = "DI-UNG-NHAY-CAM";
const CONDITION = "BENH-NEN-NHAY-CAM";

/** Chờ điều kiện đúng (sự kiện nghiệp vụ được xử lý bất đồng bộ sau khi request trả về). */
async function eventually(check: () => Promise<boolean>, timeoutMs = 3000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await check()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("Hết thời gian chờ điều kiện");
}

describeWhen(INBOX || BROADCAST || REPORTS, "STAGE6_E2E")("GĐ6 · thông báo và báo cáo (UC-13, UC-14, UC-15)", () => {
	let app: INestApplication;
	let dataSource: DataSource;
	let w: World;
	let events: DomainEventPublisher;
	let expectSchema: ReturnType<typeof openApiMatcher>;

	const http = () => api(app);
	const today = () => todayInSchool();
	const as = (who: Who) => w[who];

	beforeAll(async () => {
		expectSchema = openApiMatcher();
		({ app, dataSource } = await createTestApp());
		events = app.get(DomainEventPublisher, { strict: false });
	});
	afterAll(async () => { await app?.close(); });
	// Thông báo từ sự kiện nghiệp vụ được ghi bất đồng bộ: chờ ghi xong rồi mới TRUNCATE, tránh lọt sang test sau.
	beforeEach(async () => {
		await events.waitForIdle();
		await resetDatabase(dataSource);
		w = await seedWorld(dataSource);
	});
	afterEach(async () => {
		await events.waitForIdle();
	});

	/** Thêm thông báo có sẵn cho một người nhận. createdAt tăng dần theo `minutesAgo` nhỏ dần. */
	async function insertNotification(recipientId: string, opts: { title?: string; minutesAgo?: number; read?: boolean; createdAt?: string } = {}) {
		const createdAt = opts.createdAt ?? new Date(Date.now() - (opts.minutesAgo ?? 0) * 60_000).toISOString();
		const rows = (await dataSource.query(
			`INSERT INTO notifications (recipient_user_id, sender_user_id, type, title, content, related_type, related_id, created_at, read_at)
			 VALUES ($1, NULL, 'SYSTEM', $2, 'Nội dung thử', NULL, NULL, $3, $4) RETURNING id`,
			[recipientId, opts.title ?? "Thông báo", createdAt, opts.read ? createdAt : null],
		)) as Array<{ id: string }>;
		return rows[0].id;
	}
	const readAtOf = async (id: string) =>
		((await dataSource.query(`SELECT read_at FROM notifications WHERE id = $1`, [id])) as Array<{ read_at: Date | null }>)[0].read_at;
	const countFor = async (userId: string) =>
		Number(((await dataSource.query(`SELECT count(*)::int AS n FROM notifications WHERE recipient_user_id = $1`, [userId])) as Array<{ n: number }>)[0].n);
	const unread = async (who: Who) => (await http().get("/notifications/unread-count", as(who)).expect(200)).body.unreadCount as number;

	/* ===================================================== UC-14 xem thông báo */
	describeWhen(INBOX, "STAGE6_E2E")("UC-14 xem thông báo", () => {
		describe("danh sách", () => {
			it("E2E-N6-01 chỉ thấy thông báo của mình, mới nhất trước, đúng schema", async () => {
				await insertNotification(w.parentA.id, { title: "Cũ", minutesAgo: 30 });
				await insertNotification(w.parentA.id, { title: "Mới", minutesAgo: 1 });
				await insertNotification(w.parentB.id, { title: "Của B" });
				const res = await http().get("/notifications", w.parentA).expect(200);
				expectSchema("/notifications", "get", res);
				expect((res.body.items as Json[]).map((n) => n.title)).toEqual(["Mới", "Cũ"]);
				expect(res.body.pageInfo).toEqual({ page: 1, limit: 20, totalItems: 2, totalPages: 1 });
				expect(res.body.items[0]).toMatchObject({ type: "SYSTEM", channel: "IN_APP", isRead: false });
			});

			it("E2E-N6-02 inbox rỗng → 200, items rỗng, totalPages 0", async () => {
				const res = await http().get("/notifications", w.teacherA).expect(200);
				expectSchema("/notifications", "get", res);
				expect(res.body).toEqual({ items: [], pageInfo: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
			});

			it("E2E-N6-03 unread=true chỉ trả thông báo chưa đọc; unread=false trả tất cả", async () => {
				await insertNotification(w.parentA.id, { title: "Đã đọc", read: true });
				await insertNotification(w.parentA.id, { title: "Chưa đọc" });
				const onlyUnread = await http().get("/notifications?unread=true", w.parentA).expect(200);
				expect((onlyUnread.body.items as Json[]).map((n) => n.title)).toEqual(["Chưa đọc"]);
				const all = await http().get("/notifications?unread=false", w.parentA).expect(200);
				expect(all.body.pageInfo.totalItems).toBe(2);
			});

			it("E2E-N6-04 phân trang ổn định: 5 thông báo cùng thời điểm, các trang không trùng, không sót", async () => {
				const sameTime = new Date().toISOString();
				const ids = new Set<string>();
				for (let i = 0; i < 5; i++) ids.add(await insertNotification(w.parentA.id, { title: `N${i}`, createdAt: sameTime }));
				const seen: string[] = [];
				for (const page of [1, 2, 3]) {
					const res = await http().get(`/notifications?page=${page}&limit=2`, w.parentA).expect(200);
					expect(res.body.pageInfo).toEqual({ page, limit: 2, totalItems: 5, totalPages: 3 });
					seen.push(...(res.body.items as Json[]).map((n) => n.id as string));
				}
				expect(seen).toHaveLength(5);
				expect(new Set(seen)).toEqual(ids);
			});

			it("E2E-N6-05 trang vượt quá tổng → items rỗng nhưng pageInfo vẫn đúng", async () => {
				await insertNotification(w.parentA.id);
				const res = await http().get("/notifications?page=5", w.parentA).expect(200);
				expect(res.body).toEqual({ items: [], pageInfo: { page: 5, limit: 20, totalItems: 1, totalPages: 1 } });
			});

			it.each([
				["limit=0", "limit=0"],
				["limit=101", "limit=101"],
				["page=0", "page=0"],
				["page không phải số", "page=abc"],
				["tự khai người nhận", `recipientUserId=${randomUUID()}`],
				["tham số lạ", "foo=bar"],
			])("E2E-N6-06 %s → 400", async (_label, qs) => {
				await http().get(`/notifications?${qs}`, w.parentA).expect(400);
			});
		});

		describe("số chưa đọc", () => {
			it("E2E-N6-07 chỉ đếm chưa đọc của chính mình; đúng schema", async () => {
				await insertNotification(w.parentA.id);
				await insertNotification(w.parentA.id);
				await insertNotification(w.parentA.id, { read: true });
				await insertNotification(w.parentB.id);
				const res = await http().get("/notifications/unread-count", w.parentA).expect(200);
				expectSchema("/notifications/unread-count", "get", res);
				expect(res.body).toEqual({ unreadCount: 2 });
				expect(await unread("teacherA")).toBe(0);
			});
		});

		describe("đánh dấu đã đọc", () => {
			it("E2E-N6-08 đánh dấu một thông báo → isRead true, số chưa đọc giảm 1; đúng schema", async () => {
				const id = await insertNotification(w.parentA.id);
				await insertNotification(w.parentA.id);
				const res = await http().patch(`/notifications/${id}/read`, w.parentA).expect(200);
				expectSchema("/notifications/{notificationId}/read", "patch", res);
				expect(res.body).toMatchObject({ id, isRead: true });
				expect(await unread("parentA")).toBe(1);
			});

			it("E2E-N6-09 đánh dấu lặp lại an toàn: vẫn 200, thời điểm đọc không đổi", async () => {
				const id = await insertNotification(w.parentA.id);
				await http().patch(`/notifications/${id}/read`, w.parentA).expect(200);
				const firstReadAt = await readAtOf(id);
				expect(firstReadAt).not.toBeNull();
				await http().patch(`/notifications/${id}/read`, w.parentA).expect(200);
				expect(await readAtOf(id)).toEqual(firstReadAt);
			});

			it("E2E-N6-10 IDOR: đánh dấu thông báo của người khác → 404 và thông báo đó vẫn chưa đọc", async () => {
				const id = await insertNotification(w.parentB.id);
				await http().patch(`/notifications/${id}/read`, w.parentA).expect(404);
				expect(await readAtOf(id)).toBeNull();
				expect(await unread("parentB")).toBe(1);
			});

			it("E2E-N6-11 id không tồn tại → 404; id không phải UUID → 400", async () => {
				await http().patch(`/notifications/${randomUUID()}/read`, w.parentA).expect(404);
				await http().patch("/notifications/khong-phai-uuid/read", w.parentA).expect(400);
			});

			it("E2E-N6-12 đọc tất cả: chỉ đổi thông báo của mình, trả số vừa đổi; lần hai trả 0", async () => {
				await insertNotification(w.parentA.id);
				await insertNotification(w.parentA.id);
				await insertNotification(w.parentA.id, { read: true });
				await insertNotification(w.parentB.id);
				const res = await http().post("/notifications/read-all", w.parentA).expect(200);
				expectSchema("/notifications/read-all", "post", res);
				expect(res.body).toEqual({ updated: 2 });
				expect(await unread("parentA")).toBe(0);
				expect(await unread("parentB")).toBe(1);
				expect((await http().post("/notifications/read-all", w.parentA).expect(200)).body).toEqual({ updated: 0 });
			});
		});

		it.each([
			["GET", "/notifications"],
			["GET", "/notifications/unread-count"],
			["POST", "/notifications/read-all"],
			["PATCH", "/notifications/00000000-0000-4000-8000-000000000000/read"],
		])("E2E-N6-13 chưa đăng nhập %s %s → 401", async (method, path) => {
			const call = method === "GET" ? http().get(path) : method === "POST" ? http().post(path) : http().patch(path);
			await call.expect(401);
		});

		it("E2E-N6-14 cập nhật hồ sơ sức khỏe → phụ huynh của trẻ nhận thông báo HEALTH, phụ huynh khác không", async () => {
			await http().post(`/children/${w.an.id}/allergies`, w.medical).send({ allergen: "Tôm", severity: "MILD" }).expect(201);
			await eventually(async () => (await unread("parentA")) === 1);
			const res = await http().get("/notifications", w.parentA).expect(200);
			expect(res.body.items[0]).toMatchObject({ type: "HEALTH", relatedId: w.an.id, isRead: false });
			expect(JSON.stringify(res.body)).not.toContain("Tôm");
			expect(await unread("parentB")).toBe(0);
		});

		describe("thông báo tự động từ điểm danh và đơn nghỉ (stage 6, bước 4)", () => {
			const inbox = async (who: Who) => (await http().get("/notifications", as(who)).expect(200)).body.items as Json[];
			const leave = () => ({ childId: w.an.id, fromDate: addDays(today(), 1), toDate: addDays(today(), 2), reason: "Bé bị cảm" });

			it("E2E-N6-15 check-in → phụ huynh của trẻ nhận thông báo ATTENDANCE; phụ huynh khác, giáo viên không", async () => {
				await http().post("/attendance/check-in", w.teacherA).send({ childId: w.an.id }).expect(201);
				await events.waitForIdle();
				const items = await inbox("parentA");
				expect(items).toHaveLength(1);
				expect(items[0]).toMatchObject({ type: "ATTENDANCE", relatedId: w.an.id, isRead: false });
				expect(items[0].title).toContain("đã đến lớp");
				expect(await unread("parentB")).toBe(0);
				expect(await unread("teacherA")).toBe(0);
			});

			it("E2E-N6-16 check-in rồi check-out → phụ huynh nhận hai thông báo, mới nhất là ra về", async () => {
				await http().post("/attendance/check-in", w.teacherA).send({ childId: w.an.id }).expect(201);
				await events.waitForIdle();
				await http().post("/attendance/check-out", w.teacherA).send({ childId: w.an.id }).expect(200);
				await events.waitForIdle();
				const items = await inbox("parentA");
				expect(items).toHaveLength(2);
				expect(items[0].title).toContain("đã ra về");
			});

			it("E2E-N6-17 điểm danh thất bại (giáo viên lớp khác → 403) không tạo thông báo", async () => {
				await http().post("/attendance/check-in", w.teacherB).send({ childId: w.an.id }).expect(403);
				await events.waitForIdle();
				expect(await unread("parentA")).toBe(0);
			});

			it("E2E-N6-18 phụ huynh gửi đơn nghỉ → giáo viên lớp nhận LEAVE có tên trẻ; giáo viên lớp khác, phụ huynh không", async () => {
				const created = (await http().post("/leave-requests", w.parentA).send(leave()).expect(201)).body as Json;
				await events.waitForIdle();
				const items = await inbox("teacherA");
				expect(items).toHaveLength(1);
				expect(items[0]).toMatchObject({ type: "LEAVE", relatedId: created.id });
				expect(items[0].title).toContain("An");
				expect(await unread("teacherB")).toBe(0);
				expect(await unread("parentA")).toBe(0);
			});

			it("E2E-N6-19 giáo viên duyệt đơn → phụ huynh tạo đơn nhận thông báo đã duyệt", async () => {
				const created = (await http().post("/leave-requests", w.parentA).send(leave()).expect(201)).body as Json;
				await http().post(`/leave-requests/${created.id}/approve`, w.teacherA).expect(200);
				await events.waitForIdle();
				const items = await inbox("parentA");
				expect(items).toHaveLength(1);
				expect(items[0]).toMatchObject({ type: "LEAVE", relatedId: created.id });
				expect(items[0].title).toContain("đã được duyệt");
			});

			it("E2E-N6-20 giáo viên từ chối đơn → phụ huynh nhận thông báo bị từ chối kèm lý do", async () => {
				const created = (await http().post("/leave-requests", w.parentA).send(leave()).expect(201)).body as Json;
				await http().post(`/leave-requests/${created.id}/reject`, w.teacherA).send({ reason: "Trùng ngày khám sức khỏe" }).expect(200);
				await events.waitForIdle();
				const items = await inbox("parentA");
				expect(items).toHaveLength(1);
				expect(items[0].title).toContain("bị từ chối");
				expect(items[0].content).toContain("Trùng ngày khám sức khỏe");
			});

			it("E2E-N6-21 thông báo tự động vẫn tôn trọng IDOR: phụ huynh B không đánh dấu được thông báo của phụ huynh A", async () => {
				await http().post("/attendance/check-in", w.teacherA).send({ childId: w.an.id }).expect(201);
				await events.waitForIdle();
				const [item] = await inbox("parentA");
				await http().patch(`/notifications/${item.id}/read`, w.parentB).expect(404);
				expect(await unread("parentA")).toBe(1);
			});
		});
	});

	/* ===================================================== UC-13 gửi thông báo */
	describeWhen(BROADCAST, "STAGE6_E2E")("UC-13 gửi thông báo cho phụ huynh", () => {
		const broadcast = (body: Json, who: Who = "teacherA") =>
			http().post("/notifications/broadcast", as(who)).send({ title: "Họp phụ huynh", content: "Thứ Bảy 8h tại lớp.", ...body });

		/** Phụ huynh C chỉ có con đã nghỉ học; lớp Lá 1 của cô A có một trẻ chưa liên kết phụ huynh. */
		async function seedExtra() {
			const users = dataSource.getRepository(User);
			const parentC = await users.save(users.create({ email: "parent.c@test.vn", fullName: "Phụ Huynh C", role: "PARENT", status: "ACTIVE", passwordHash: "x" }));
			const links = dataSource.getRepository(ChildParent);
			await links.save(links.create({ childId: w.withdrawn.id, parentUserId: parentC.id, relationship: "MOTHER" }));
			const classes = dataSource.getRepository(Classroom);
			const classC = await classes.save(classes.create({ name: "Lá 1", academicYear: "2026-2027", status: "ACTIVE" }));
			const assignments = dataSource.getRepository(ClassTeacher);
			await assignments.save(assignments.create({ classId: classC.id, teacherUserId: w.teacherA.id }));
			const children = dataSource.getRepository(Child);
			const orphan = await children.save(children.create({ name: "Dung", dateOfBirth: "2021-05-01", gender: "FEMALE", address: null, avatarUrl: null, classId: classC.id, status: "ACTIVE" }));
			return { parentC, classC, orphan };
		}

		describe("gửi cả lớp", () => {
			it("E2E-B6-01 giáo viên gửi lớp mình → 201; mỗi phụ huynh của trẻ đang học nhận đúng một thông báo", async () => {
				const res = await broadcast({ classId: w.classA.id, title: "  Họp phụ huynh  " }).expect(201);
				expectSchema("/notifications/broadcast", "post", res);
				expect(res.body).toEqual({ recipientCount: 2, notificationCount: 2 });
				for (const who of ["parentA", "parentB"] as const) {
					const inbox = await http().get("/notifications", as(who)).expect(200);
					expect(inbox.body.items).toHaveLength(1);
					expect(inbox.body.items[0]).toMatchObject({ type: "ANNOUNCEMENT", title: "Họp phụ huynh", content: "Thứ Bảy 8h tại lớp.", isRead: false });
				}
			});

			it("E2E-B6-02 lưu người gửi là giáo viên và thời điểm gửi", async () => {
				const before = Date.now();
				await broadcast({ classId: w.classA.id }).expect(201);
				const rows = (await dataSource.query(`SELECT sender_user_id, created_at FROM notifications`)) as Array<{ sender_user_id: string; created_at: Date }>;
				expect(rows.length).toBeGreaterThan(0);
				for (const row of rows) {
					expect(row.sender_user_id).toBe(w.teacherA.id);
					expect(new Date(row.created_at).getTime()).toBeGreaterThanOrEqual(before - 5_000);
				}
			});

			it("E2E-B6-03 phụ huynh chỉ có con đã nghỉ học không nhận; giáo viên, quản lý không nhận", async () => {
				const { parentC } = await seedExtra();
				await broadcast({ classId: w.classA.id }).expect(201);
				expect(await countFor(parentC.id)).toBe(0);
				for (const who of ["teacherA", "manager"] as const) expect(await countFor(as(who).id)).toBe(0);
			});

			it("E2E-B6-04 phụ huynh có hai con cùng lớp chỉ nhận một thông báo", async () => {
				await dataSource.getRepository(ChildParent).save({ childId: w.binh.id, parentUserId: w.parentA.id, relationship: "FATHER" });
				const res = await broadcast({ classId: w.classA.id }).expect(201);
				expect(res.body).toEqual({ recipientCount: 2, notificationCount: 2 });
				expect(await countFor(w.parentA.id)).toBe(1);
			});

			it("E2E-B6-05 lớp không có phụ huynh nào → không tạo thông báo; trả 201 với 0 hoặc lỗi rõ ràng", async () => {
				const { classC } = await seedExtra();
				const res = await broadcast({ classId: classC.id });
				expect([201, 409]).toContain(res.status);
				if (res.status === 201) expect(res.body).toEqual({ recipientCount: 0, notificationCount: 0 });
				const total = Number(((await dataSource.query(`SELECT count(*)::int AS n FROM notifications`)) as Array<{ n: number }>)[0].n);
				expect(total).toBe(0);
			});
		});

		describe("gửi nhóm trẻ", () => {
			it("E2E-B6-06 chỉ phụ huynh của trẻ được chọn nhận", async () => {
				const res = await broadcast({ childIds: [w.an.id] }).expect(201);
				expect(res.body).toEqual({ recipientCount: 1, notificationCount: 1 });
				expect(await unread("parentA")).toBe(1);
				expect(await unread("parentB")).toBe(0);
			});

			it("E2E-B6-07 có trẻ lớp khác trong nhóm → 403 và không gửi cho ai", async () => {
				await broadcast({ childIds: [w.an.id, w.chi.id] }).expect(403);
				expect(await unread("parentA")).toBe(0);
				expect(await unread("parentB")).toBe(0);
			});

			it("E2E-B6-08 phụ huynh chung của trẻ hai lớp: cô B gửi Chi → phụ huynh B nhận, phụ huynh A không", async () => {
				await broadcast({ childIds: [w.chi.id] }, "teacherB").expect(201);
				expect(await unread("parentB")).toBe(1);
				expect(await unread("parentA")).toBe(0);
			});
		});

		describe("dữ liệu không hợp lệ", () => {
			it.each([
				["tiêu đề rỗng", { classId: "A", title: "" }],
				["tiêu đề toàn dấu cách", { classId: "A", title: "   " }],
				["tiêu đề quá 200 ký tự", { classId: "A", title: "a".repeat(201) }],
				["nội dung rỗng", { classId: "A", content: "" }],
				["nội dung toàn dấu cách", { classId: "A", content: "  " }],
				["nội dung quá 5000 ký tự", { classId: "A", content: "a".repeat(5001) }],
				["thiếu tiêu đề", { classId: "A", title: undefined }],
				["thiếu nội dung", { classId: "A", content: undefined }],
				["không có lớp lẫn trẻ", {}],
				["vừa có lớp vừa có trẻ", { classId: "A", childIds: ["AN"] }],
				["classId không phải UUID", { classId: "lop-1" }],
				["childIds rỗng", { childIds: [] }],
				["childIds lặp", { childIds: ["AN", "AN"] }],
				["childIds có phần tử không phải UUID", { childIds: ["abc"] }],
				["tự khai danh sách người nhận", { classId: "A", recipientUserIds: ["PB"] }],
				["trường lạ", { classId: "A", priority: "HIGH" }],
			])("E2E-B6-09 %s → 400 và không tạo thông báo", async (_label, patch) => {
				const body: Json = JSON.parse(JSON.stringify(patch));
				if (body.classId === "A") body.classId = w.classA.id;
				if (Array.isArray(body.childIds)) body.childIds = body.childIds.map((id: string) => (id === "AN" ? w.an.id : id));
				if (Array.isArray(body.recipientUserIds)) body.recipientUserIds = [w.parentB.id];
				if ("title" in patch && patch.title === undefined) body.title = undefined;
				if ("content" in patch && patch.content === undefined) body.content = undefined;
				await http().post("/notifications/broadcast", w.teacherA).send({ title: "Họp", content: "Nội dung", ...body }).expect(400);
				expect(await countFor(w.parentA.id)).toBe(0);
				expect(await countFor(w.parentB.id)).toBe(0);
			});
		});

		describe("quyền", () => {
			it("E2E-B6-10 giáo viên gửi lớp không phụ trách → 403", async () => {
				await broadcast({ classId: w.classB.id }).expect(403);
				expect(await unread("parentB")).toBe(0);
			});

			it("E2E-B6-11 lớp không tồn tại → 403 hoặc 404, không gửi gì", async () => {
				const res = await broadcast({ classId: randomUUID() });
				expect([403, 404]).toContain(res.status);
			});

			it.each(["parentA", "manager", "medical", "admin"] as const)("E2E-B6-12 %s không gửi được → 403", async (who) => {
				await broadcast({ classId: w.classA.id }, who).expect(403);
				expect(await countFor(w.parentB.id)).toBe(0);
			});

			it("E2E-B6-13 chưa đăng nhập → 401", async () => {
				await http().post("/notifications/broadcast").send({ classId: w.classA.id, title: "x", content: "y" }).expect(401);
			});
		});
	});

	/* ===================================================== UC-15 báo cáo */
	describeWhen(REPORTS, "STAGE6_E2E")("UC-15 báo cáo", () => {
		const D1 = () => addDays(today(), -10);
		const D2 = () => addDays(today(), -9);
		const D3 = () => addDays(today(), -8);
		const range = (from: string, to: string) => `from=${from}&to=${to}`;

		/** Ghi thẳng điểm danh ngày cũ (API điểm danh chỉ cho ngày hôm nay). */
		async function attend(childId: string, date: string, status: "PRESENT" | "ABSENT" | "LATE" | "EARLY_LEAVE") {
			const checkIn = status === "ABSENT" ? null : `${date}T08:00:00+07:00`;
			const checkOut = status === "EARLY_LEAVE" ? `${date}T10:00:00+07:00` : null;
			await dataSource.query(
				`INSERT INTO attendance (child_id, date, status, check_in_time, check_out_time, recorded_by_user_id) VALUES ($1, $2, $3, $4, $5, $6)`,
				[childId, date, status, checkIn, checkOut, w.teacherA.id],
			);
		}

		/**
		 * Lớp A (An, Bình đang học; 1 trẻ đã nghỉ), lớp B (Chi).
		 * D1: An PRESENT, Bình ABSENT, Chi PRESENT.   D2: An LATE, Bình EARLY_LEAVE, Chi ABSENT.   D3: An PRESENT.
		 */
		async function seedAttendance() {
			await attend(w.an.id, D1(), "PRESENT");
			await attend(w.binh.id, D1(), "ABSENT");
			await attend(w.chi.id, D1(), "PRESENT");
			await attend(w.an.id, D2(), "LATE");
			await attend(w.binh.id, D2(), "EARLY_LEAVE");
			await attend(w.chi.id, D2(), "ABSENT");
			await attend(w.an.id, D3(), "PRESENT");
		}

		describe("báo cáo điểm danh", () => {
			it("E2E-R6-01 chỉ có PRESENT/ABSENT: đếm và tỷ lệ khớp dữ liệu nguồn; đúng schema", async () => {
				await seedAttendance();
				const res = await http().get(`/reports/attendance?${range(D1(), D1())}`, w.manager).expect(200);
				expectSchema("/reports/attendance", "get", res);
				expect(res.body).toMatchObject({ from: D1(), to: D1(), totalChildren: 3, presentCount: 2 });
				expect(res.body.attendanceRate).toBeCloseTo(2 / 3, 2);
			});

			it("E2E-R6-02 lọc theo lớp: chỉ trẻ lớp đó, không tính trẻ đã nghỉ", async () => {
				await seedAttendance();
				const res = await http().get(`/reports/attendance?classId=${w.classA.id}&${range(D1(), D1())}`, w.manager).expect(200);
				expect(res.body).toMatchObject({ totalChildren: 2, presentCount: 1 });
				expect(res.body.attendanceRate).toBeCloseTo(0.5, 2);
			});

			it("E2E-R6-03 đếm đi muộn, về sớm; muộn và về sớm vẫn tính là có đi học", async () => {
				await seedAttendance();
				const res = await http().get(`/reports/attendance?${range(D2(), D2())}`, w.manager).expect(200);
				expectSchema("/reports/attendance", "get", res);
				expect(res.body).toMatchObject({ lateCount: 1, earlyLeaveCount: 1 });
				expect(res.body.attendanceRate).toBeCloseTo(2 / 3, 2);
			});

			it("E2E-R6-04 khoảng ngày bao trọn: ngày ngoài khoảng không được tính", async () => {
				await seedAttendance();
				await attend(w.chi.id, addDays(today(), -30), "ABSENT");
				const res = await http().get(`/reports/attendance?${range(D1(), D3())}`, w.manager).expect(200);
				// 7 bản ghi trong khoảng, 5 có đi học (PRESENT, LATE, EARLY_LEAVE)
				expect(res.body.attendanceRate).toBeCloseTo(5 / 7, 2);
				expect(res.body).toMatchObject({ from: D1(), to: D3(), lateCount: 1, earlyLeaveCount: 1 });
			});

			it("E2E-R6-05 không có dữ liệu trong khoảng → 200 với số 0, không lỗi", async () => {
				const res = await http().get(`/reports/attendance?${range(D1(), D3())}`, w.manager).expect(200);
				expectSchema("/reports/attendance", "get", res);
				expect(res.body).toMatchObject({ presentCount: 0, attendanceRate: 0 });
			});
		});

		describe("báo cáo theo lớp", () => {
			it("E2E-R6-06 mỗi lớp một dòng; sĩ số chỉ tính trẻ đang học; tỷ lệ theo từng lớp; đúng schema", async () => {
				await seedAttendance();
				const res = await http().get(`/reports/classes?${range(D1(), D2())}`, w.manager).expect(200);
				expectSchema("/reports/classes", "get", res);
				const byId = new Map((res.body as Json[]).map((row) => [row.classId, row]));
				expect(byId.get(w.classA.id)).toMatchObject({ className: "Mầm 1", childCount: 2 });
				expect(byId.get(w.classB.id)).toMatchObject({ className: "Chồi 1", childCount: 1 });
				// Lớp A: 4 bản ghi, 3 có đi học. Lớp B: 2 bản ghi, 1 có đi học.
				expect(byId.get(w.classA.id)!.attendanceRate).toBeCloseTo(0.75, 2);
				expect(byId.get(w.classB.id)!.attendanceRate).toBeCloseTo(0.5, 2);
			});
		});

		describe("báo cáo sức khỏe", () => {
			async function seedHealth() {
				await http().post(`/children/${w.an.id}/allergies`, w.medical).send({ allergen: ALLERGEN, severity: "SEVERE", note: ALLERGEN }).expect(201);
				const stopped = (await http().post(`/children/${w.binh.id}/allergies`, w.medical).send({ allergen: "Sữa", severity: "MILD" }).expect(201)).body as Json;
				await http().patch(`/allergies/${stopped.id}`, w.medical).send({ active: false }).expect(200);
				await http().post(`/children/${w.chi.id}/medical-conditions`, w.medical).send({ name: CONDITION, note: CONDITION }).expect(201);
				// Trẻ đã nghỉ học: ghi thẳng database, không được tính vào báo cáo
				await dataSource.query(`INSERT INTO allergies (child_id, allergen, severity, active) VALUES ($1, 'Trứng', 'MILD', true)`, [w.withdrawn.id]);
			}

			it("E2E-R6-07 chỉ đếm trẻ đang học có dị ứng/bệnh nền đang theo dõi; đúng schema", async () => {
				await seedHealth();
				const res = await http().get(`/reports/health?${range(addDays(today(), -30), today())}`, w.manager).expect(200);
				expectSchema("/reports/health", "get", res);
				expect(res.body).toMatchObject({ childrenWithAllergy: 1, childrenWithCondition: 1 });
			});

			it("E2E-R6-08 lọc theo lớp", async () => {
				await seedHealth();
				const res = await http().get(`/reports/health?classId=${w.classB.id}&${range(addDays(today(), -30), today())}`, w.manager).expect(200);
				expect(res.body).toMatchObject({ childrenWithAllergy: 0, childrenWithCondition: 1 });
			});

			it("E2E-R6-09 chỉ có số tổng hợp: không lộ tên trẻ, tên dị ứng, bệnh nền hay ghi chú", async () => {
				await seedHealth();
				const res = await http().get(`/reports/health?${range(addDays(today(), -30), today())}`, w.manager).expect(200);
				const text = JSON.stringify(res.body);
				for (const secret of [ALLERGEN, CONDITION, "Bình", w.an.id, w.binh.id, w.chi.id]) expect(text).not.toContain(secret);
			});
		});

		describe("bộ lọc và quyền (cả 3 báo cáo)", () => {
			const PATHS = ["/reports/attendance", "/reports/classes", "/reports/health"] as const;

			it.each(PATHS)("E2E-R6-10 %s: ngày bắt đầu sau ngày kết thúc → 400", async (path) => {
				await http().get(`${path}?${range(D2(), D1())}`, w.manager).expect(400);
			});

			it.each(PATHS)("E2E-R6-11 %s: thiếu from hoặc to, sai định dạng ngày → 400", async (path) => {
				await http().get(`${path}?to=${D1()}`, w.manager).expect(400);
				await http().get(`${path}?from=${D1()}`, w.manager).expect(400);
				await http().get(`${path}?from=01/11/2026&to=${D1()}`, w.manager).expect(400);
				await http().get(`${path}?from=2026-02-30&to=2026-03-01`, w.manager).expect(400);
			});

			it("E2E-R6-12 from = to (một ngày) hợp lệ", async () => {
				for (const path of PATHS) await http().get(`${path}?${range(D1(), D1())}`, w.manager).expect(200);
			});

			it.each(["/reports/attendance", "/reports/health"] as const)("E2E-R6-13 %s: classId không phải UUID → 400; lớp không tồn tại → 404", async (path) => {
				await http().get(`${path}?classId=abc&${range(D1(), D1())}`, w.manager).expect(400);
				await http().get(`${path}?classId=${randomUUID()}&${range(D1(), D1())}`, w.manager).expect(404);
			});

			it.each(PATHS.flatMap((path) => ROLES_EXCEPT_MANAGER.map((who) => [path, who] as const)))("E2E-R6-14 %s: %s → 403", async (path, who) => {
				await http().get(`${path}?${range(D1(), D1())}`, as(who)).expect(403);
			});

			it.each(PATHS)("E2E-R6-15 %s: chưa đăng nhập → 401", async (path) => {
				await http().get(`${path}?${range(D1(), D1())}`).expect(401);
			});
		});
	});
});
