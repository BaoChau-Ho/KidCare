import { Controller, Get, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import type { AuthenticatedRequest } from "../auth/jwt-auth.guard";
import { ReportQueryDto } from "./dto/report-query.dto";
import { ReportsService } from "./reports.service";

@Controller("reports")
@UseGuards(JwtAuthGuard)
export class ReportsController {
	constructor(private readonly reports: ReportsService) {}

	@Get("attendance")
	attendance(@Query() query: ReportQueryDto, @Req() request: AuthenticatedRequest) {
		return this.reports.attendance(query, request.user);
	}

	@Get("classes")
	classes(@Query() query: ReportQueryDto, @Req() request: AuthenticatedRequest) {
		return this.reports.classes(query, request.user);
	}

	@Get("health")
	health(@Query() query: ReportQueryDto, @Req() request: AuthenticatedRequest) {
		return this.reports.health(query, request.user);
	}
}
