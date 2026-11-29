import { Controller, Get, Param, ParseUUIDPipe, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import type { AuthenticatedRequest } from "../auth/jwt-auth.guard";
import { ActivitiesService } from "./activities.service";

// Tách route ảnh khỏi controller có JWT guard để thẻ <img> có thể tải ảnh bình thường.
@Controller("uploads/activities")
@UseGuards(JwtAuthGuard)
export class ActivityImagesController {
	constructor(private readonly activities: ActivitiesService) {}
	@Get(":activityId/:imageId")
	async read(
		@Param("activityId", ParseUUIDPipe) activityId: string,
		@Param("imageId", ParseUUIDPipe) imageId: string,
		@Req() request: AuthenticatedRequest,
		@Res() response: Response,
	) {
		const image = await this.activities.getImage(activityId, imageId, request.user);
		response.type(image.mimeType).send(image.buffer);
	}
}
