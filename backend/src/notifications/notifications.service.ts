import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { DataSource, EntityManager, In } from "typeorm";
import { AuditLogsService } from "../audit-logs/audit-logs.service";
import { Child } from "../children/child.entity";
import { ChildParent } from "../children/child-parent.entity";
import { Classroom } from "../classes/class.entity";
import { ClassTeacher } from "../classes/class-teacher.entity";
import type { User } from "../users/user.entity";
import { ListNotificationsQueryDto } from "./dto/list-notifications-query.dto";
import { MarkRelatedNotificationsReadDto } from "./dto/mark-related-notifications-read.dto";
import { BroadcastNotificationDto } from "./dto/broadcast-notification.dto";
import { Notification } from "./notification.entity";

type NotificationActor = Pick<User, "id" | "role"> & Partial<Pick<User, "fullName">>;

@Injectable()
export class NotificationsService {
	constructor(private readonly dataSource: DataSource, private readonly audit: AuditLogsService) {}

	async list(actor: NotificationActor, query: ListNotificationsQueryDto) {
		const qb = this.dataSource.getRepository(Notification)
			.createQueryBuilder("notification")
			.where("notification.recipientUserId = :recipientUserId", { recipientUserId: actor.id });
		if (query.unread) qb.andWhere("notification.readAt IS NULL");
		qb.orderBy("notification.createdAt", "DESC")
			.addOrderBy("notification.id", "DESC")
			.skip((query.page - 1) * query.limit)
			.take(query.limit);
		const [items, totalItems] = await qb.getManyAndCount();
		return {
			items: items.map((item) => this.toResponse(item)),
			pageInfo: {
				page: query.page,
				limit: query.limit,
				totalItems,
				totalPages: Math.ceil(totalItems / query.limit),
			},
		};
	}

	async unreadCount(actor: NotificationActor) {
		const unreadCount = await this.dataSource.getRepository(Notification)
			.createQueryBuilder("notification")
			.where("notification.recipientUserId = :recipientUserId", { recipientUserId: actor.id })
			.andWhere("notification.readAt IS NULL")
			.getCount();
		return { unreadCount };
	}

	async markRead(id: string, actor: NotificationActor) {
		const repository = this.dataSource.getRepository(Notification);
		const item = await repository.findOneBy({ id, recipientUserId: actor.id });
		if (!item) throw this.notFound();
		if (!item.readAt) {
			item.readAt = new Date();
			await repository.save(item);
		}
		return this.toResponse(item);
	}

	async markAllRead(actor: NotificationActor) {
		const result = await this.dataSource.getRepository(Notification)
			.createQueryBuilder()
			.update(Notification)
			.set({ readAt: () => "now()" })
			.where('"recipient_user_id" = :recipientUserId AND "read_at" IS NULL', { recipientUserId: actor.id })
			.execute();
		return { updated: result.affected ?? 0 };
	}

	async markRelatedRead(dto: MarkRelatedNotificationsReadDto, actor: NotificationActor) {
		const result = await this.dataSource.getRepository(Notification)
			.createQueryBuilder()
			.update(Notification)
			.set({ readAt: () => "now()" })
			.where('"recipient_user_id" = :recipientUserId', { recipientUserId: actor.id })
			.andWhere('"related_type" = :relatedType', { relatedType: dto.relatedType })
			.andWhere('"related_id" IN (:...relatedIds)', { relatedIds: [...new Set(dto.relatedIds)] })
			.andWhere('"read_at" IS NULL')
			.execute();
		return { updated: result.affected ?? 0 };
	}

	async broadcast(dto: BroadcastNotificationDto, actor: NotificationActor) {
		if (actor.role !== "TEACHER") {
			throw new ForbiddenException({ code: "ROLE_NOT_ALLOWED", message: "Chỉ giáo viên mới được gửi thông báo lớp." });
		}
		if (Boolean(dto.classId) === Boolean(dto.childIds)) {
			throw new BadRequestException({ code: "VALIDATION_ERROR", message: "Chọn classId hoặc childIds, không gửi đồng thời cả hai." });
		}

		let selected: Child[];
		let relatedType: string;
		let relatedId: string | null;
		let resourceType: string;
		let resourceId: string;
		let className: string | null = null;
		if (dto.classId) {
			const classroom = await this.dataSource.getRepository(Classroom).findOneBy({ id: dto.classId });
			if (!classroom) throw new NotFoundException({ code: "CLASS_NOT_FOUND", message: "Không tìm thấy lớp." });
			const assigned = await this.dataSource.getRepository(ClassTeacher).exist({ where: { classId: classroom.id, teacherUserId: actor.id } });
			if (!assigned) throw new ForbiddenException({ code: "CLASS_ACCESS_DENIED", message: "Bạn không phụ trách lớp này." });
			selected = await this.dataSource.getRepository(Child).findBy({ classId: classroom.id, status: "ACTIVE" });
			relatedType = "class";
			relatedId = classroom.id;
			resourceType = "class";
			resourceId = classroom.id;
			className = classroom.name;
		} else {
			const childIds = dto.childIds!;
			selected = await this.dataSource.getRepository(Child).findBy({ id: In(childIds) });
			const assignments = await this.dataSource.getRepository(ClassTeacher).findBy({ teacherUserId: actor.id });
			const assignedClassIds = new Set(assignments.map(({ classId }) => classId));
			if (selected.length !== childIds.length || selected.some((child) => child.status !== "ACTIVE" || !assignedClassIds.has(child.classId))) {
				throw new ForbiddenException({ code: "CHILD_ACCESS_DENIED", message: "Có trẻ không thuộc lớp bạn phụ trách hoặc không còn hoạt động." });
			}
			relatedType = "child";
			relatedId = selected.length === 1 ? selected[0].id : null;
			resourceType = "child";
			resourceId = selected[0].id;
			const classroom = await this.dataSource.getRepository(Classroom).findOneBy({ id: selected[0].classId });
			className = selected.length === 1 ? classroom?.name ?? null : null;
		}
		const links = selected.length
			? await this.dataSource.getRepository(ChildParent).find({ where: selected.map(({ id }) => ({ childId: id })), select: { parentUserId: true } })
			: [];
		const recipients = [...new Set(links.map(({ parentUserId }) => parentUserId))];
		if (!recipients.length) {
			throw new ConflictException({ code: "NO_RECIPIENTS", message: "Không có phụ huynh nào để nhận thông báo." });
		}

		await this.dataSource.transaction(async (manager) => {
			await this.createForUsers(recipients, {
				type: "ANNOUNCEMENT", title: dto.title, content: dto.content,
				relatedType, relatedId, senderUserId: actor.id,
			}, manager);
			await this.audit.record(manager, {
				actorUserId: actor.id, actorName: actor.fullName ?? null, action: "BROADCAST",
				resourceType, resourceId,
				newValue: { recipientCount: recipients.length, ...(className ? { className } : {}), childIds: selected.map(({ id }) => id) },
			});
		});
		return { recipientCount: recipients.length, notificationCount: recipients.length };
	}

	async createHealthUpdate(recipientUserIds: string[], childId: string) {
		if (!recipientUserIds.length) return;
		const repository = this.dataSource.getRepository(Notification);
		await repository.insert(recipientUserIds.map((recipientUserId) => repository.create({
			recipientUserId,
			senderUserId: null,
			type: "HEALTH",
			title: "Hồ sơ sức khỏe đã được cập nhật",
			content: "Nhà trường vừa cập nhật hồ sơ sức khỏe của bé. Đăng nhập để xem thông tin dành cho phụ huynh.",
			relatedType: "child",
			relatedId: childId,
		})));
	}

	async createForUsers(
		recipientUserIds: string[],
		input: Pick<Notification, "type" | "title" | "content" | "relatedType" | "relatedId"> &
			Partial<Pick<Notification, "senderUserId">>,
		manager?: EntityManager,
	) {
		const uniqueIds = [...new Set(recipientUserIds)];
		if (!uniqueIds.length) return;

		const repository = (manager ?? this.dataSource.manager).getRepository(Notification);
		await repository.insert(
			uniqueIds.map((recipientUserId) =>
				repository.create({
					recipientUserId,
					senderUserId: input.senderUserId ?? null,
					type: input.type,
					title: input.title,
					content: input.content,
					relatedType: input.relatedType,
					relatedId: input.relatedId,
				}),
			),
		);
	}

	private toResponse(item: Notification) {
		return {
			id: item.id,
			title: item.title,
			content: item.content,
			type: item.type,
			channel: "IN_APP",
			relatedType: item.relatedType,
			relatedId: item.relatedId,
			isRead: item.readAt !== null,
			createdAt: item.createdAt.toISOString(),
		};
	}

	private notFound() {
		return new NotFoundException({
			code: "NOTIFICATION_NOT_FOUND",
			message: "Không tìm thấy thông báo.",
		});
	}
}
