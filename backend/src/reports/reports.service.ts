import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { Classroom } from "../classes/class.entity";
import { isValidDateString, daysBetween, SCHOOL_TIME_ZONE, ATTENDANCE_END_TIME } from "../common/school-time";
import type { User } from "../users/user.entity";
import { ReportQueryDto } from "./dto/report-query.dto";

type ReportActor = Pick<User, "role">;
type Range = { from: string; to: string; classId?: string };
type Tally = { present: number; late: number; absent: number; earlyLeave: number; total: number; attendanceRate: number | null };

@Injectable()
export class ReportsService {
	constructor(private readonly dataSource: DataSource) {}

	async attendance(query: ReportQueryDto, actor: ReportActor) {
		this.assertManager(actor);
		const range = this.range(query);
		if (range.classId) await this.assertClassExists(range.classId);
		const classes = await this.dataSource.query(
			`SELECT id, name, academic_year AS "academicYear" FROM classes WHERE ($1::uuid IS NULL OR id = $1) ORDER BY name, id`,
			[range.classId ?? null],
		) as Array<{ id: string; name: string; academicYear: string }>;
		const [{ totalChildren }] = await this.dataSource.query(
			`SELECT COUNT(*)::int AS "totalChildren" FROM children ch
			 WHERE ch.status = 'ACTIVE' AND ($1::uuid IS NULL OR ch.class_id = $1)`,
			[range.classId ?? null],
		) as Array<{ totalChildren: number }>;
		const records = await this.dataSource.query(
			`SELECT c.id AS "classId", a.date::text AS date,
				COUNT(*) FILTER (WHERE a.status NOT IN ('ABSENT', 'LATE'))::int AS present,
				COUNT(*) FILTER (WHERE a.status = 'LATE')::int AS late,
				COUNT(*) FILTER (WHERE a.status = 'ABSENT')::int AS absent,
				COUNT(*) FILTER (WHERE a.status <> 'ABSENT' AND a.check_out_time IS NOT NULL
					AND to_char(a.check_out_time AT TIME ZONE $4, 'HH24:MI') < $5)::int AS "earlyLeave"
			 FROM attendance a INNER JOIN children ch ON ch.id = a.child_id INNER JOIN classes c ON c.id = ch.class_id
			 WHERE a.date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR c.id = $3)
			 GROUP BY c.id, a.date ORDER BY a.date, c.id`,
			range.classId
				? [range.from, range.to, range.classId, SCHOOL_TIME_ZONE, ATTENDANCE_END_TIME]
				: [range.from, range.to, null, SCHOOL_TIME_ZONE, ATTENDANCE_END_TIME],
		) as Array<Tally & { classId: string; date: string }>;
		const tallyFor = (rows: Array<Partial<Tally>>): Tally => {
			const counts = rows.reduce<{ present: number; late: number; absent: number; earlyLeave: number }>((sum, row) => ({
				present: sum.present + Number(row.present ?? 0),
				late: sum.late + Number(row.late ?? 0),
				absent: sum.absent + Number(row.absent ?? 0),
				earlyLeave: sum.earlyLeave + Number(row.earlyLeave ?? 0),
			}), { present: 0, late: 0, absent: 0, earlyLeave: 0 });
			const total = counts.present + counts.late + counts.absent;
			return { ...counts, total, attendanceRate: total ? Math.round(((counts.present + counts.late) / total) * 1000) / 1000 : null };
		};
		const byClass = classes.map((classroom) => ({
			classId: classroom.id, className: classroom.name, academicYear: classroom.academicYear,
			...tallyFor(records.filter((row) => row.classId === classroom.id)),
		}));
		const dates = [...new Set(records.map((row) => row.date))].sort();
		const summary = tallyFor(records);
		return {
			from: range.from,
			to: range.to,
			totalChildren: Number(totalChildren),
			presentCount: summary.present,
			lateCount: summary.late,
			absentCount: summary.absent,
			earlyLeaveCount: summary.earlyLeave,
			attendanceRate: summary.total ? summary.attendanceRate : 0,
			summary,
			byClass,
			byDay: dates.map((date) => ({ date, ...tallyFor(records.filter((row) => row.date === date)) })),
		};
	}

	async classes(query: ReportQueryDto, actor: ReportActor) {
		this.assertManager(actor);
		const range = this.range(query);
		const rows = await this.dataSource.query(
			`SELECT cl.id AS "classId", cl.name AS "className", cl.academic_year AS "academicYear",
				(SELECT COUNT(*)::int FROM children ch WHERE ch.class_id = cl.id AND ch.status = 'ACTIVE') AS "childCount",
				(SELECT COUNT(*)::int FROM class_teachers ct WHERE ct.class_id = cl.id) AS "teacherCount",
				(SELECT COUNT(*)::int FROM activities a WHERE a.class_id = cl.id AND a.date BETWEEN $1::date AND $2::date) AS "activityCount",
				(SELECT COUNT(*)::int FROM leave_requests lr JOIN children ch ON ch.id = lr.child_id
				 WHERE ch.class_id = cl.id AND lr.status = 'APPROVED' AND lr.from_date <= $2::date AND lr.to_date >= $1::date) AS "leaveCount",
				(SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE ROUND(
					(COUNT(*) FILTER (WHERE a.status NOT IN ('ABSENT', 'LATE')) + COUNT(*) FILTER (WHERE a.status = 'LATE'))::numeric / COUNT(*), 3)::float END
				 FROM attendance a JOIN children ch ON ch.id = a.child_id
				 WHERE ch.class_id = cl.id AND a.date BETWEEN $1::date AND $2::date) AS "attendanceRate"
			 FROM classes cl WHERE cl.status = 'ACTIVE' ORDER BY cl.name, cl.id`,
			[range.from, range.to],
		) as Array<Record<string, unknown>>;
		return rows.map((row) => ({
			...row,
			childCount: Number(row.childCount), teacherCount: Number(row.teacherCount),
			activityCount: Number(row.activityCount), leaveCount: Number(row.leaveCount),
			attendanceRate: row.attendanceRate === null ? null : Number(row.attendanceRate),
		}));
	}

	async health(query: ReportQueryDto, actor: ReportActor) {
		this.assertManager(actor);
		const range = this.range(query);
		if (range.classId) await this.assertClassExists(range.classId);
		const parameters = [range.from, range.to, range.classId ?? null, SCHOOL_TIME_ZONE];
		const [row] = await this.dataSource.query(
			`WITH selected_children AS (
				SELECT ch.id, ch.status FROM children ch WHERE ($3::uuid IS NULL OR ch.class_id = $3)
			)
			SELECT
				(SELECT COUNT(*)::int FROM selected_children WHERE status = 'ACTIVE') AS "childCount",
				(SELECT COUNT(DISTINCT sc.id)::int FROM selected_children sc JOIN allergies a ON a.child_id = sc.id AND a.active = true WHERE sc.status = 'ACTIVE') AS "childrenWithAllergy",
				(SELECT COUNT(DISTINCT sc.id)::int FROM selected_children sc JOIN medical_conditions mc ON mc.child_id = sc.id AND mc.active = true WHERE sc.status = 'ACTIVE') AS "childrenWithCondition",
				(SELECT COUNT(*)::int FROM health_records hr JOIN selected_children sc ON sc.id = hr.child_id WHERE (hr.recorded_at AT TIME ZONE $4)::date BETWEEN $1::date AND $2::date) AS measurements,
				(SELECT COUNT(*)::int FROM health_records hr JOIN selected_children sc ON sc.id = hr.child_id WHERE (hr.recorded_at AT TIME ZONE $4)::date BETWEEN $1::date AND $2::date AND hr.temperature >= 37.5) AS "feverCases",
				(SELECT COUNT(*)::int FROM vaccinations v JOIN selected_children sc ON sc.id = v.child_id WHERE v.vaccinated_at BETWEEN $1::date AND $2::date) AS "vaccinationsGiven",
				(SELECT COUNT(*)::int FROM vaccinations v JOIN selected_children sc ON sc.id = v.child_id WHERE v.next_due_date BETWEEN (now() AT TIME ZONE $4)::date AND (now() AT TIME ZONE $4)::date + 30) AS "vaccinationsDueSoon",
				(SELECT COUNT(*)::int FROM medical_visits mv JOIN selected_children sc ON sc.id = mv.child_id WHERE (mv.visited_at AT TIME ZONE $4)::date BETWEEN $1::date AND $2::date) AS "medicalVisits"`,
			parameters,
		) as Array<Record<string, number>>;
		return { from: range.from, to: range.to, ...row };
	}

	private range(query: ReportQueryDto): Range {
		const to = query.to;
		const from = query.from;
		if (!isValidDateString(from)) throw this.invalid("Ngày bắt đầu không hợp lệ.", "from");
		if (!isValidDateString(to)) throw this.invalid("Ngày kết thúc không hợp lệ.", "to");
		if (from > to) throw this.invalid("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.", "from");
		if (daysBetween(from, to) > 365) throw this.invalid("Khoảng thời gian tối đa là 366 ngày.", "to");
		return { from, to, classId: query.classId };
	}

	private async assertClassExists(id: string) {
		const exists = await this.dataSource.getRepository(Classroom).exist({ where: { id } });
		if (!exists) throw new NotFoundException({ code: "CLASS_NOT_FOUND", message: "Không tìm thấy lớp." });
	}
	private assertManager(actor: ReportActor) {
		if (actor.role !== "MANAGER") throw new ForbiddenException({ code: "ROLE_NOT_ALLOWED", message: "Chỉ quản lý mới được xem báo cáo." });
	}
	private invalid(message: string, field: string) {
		return new BadRequestException({ code: "VALIDATION_ERROR", message, field });
	}
}
