import { Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards, Body } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import type { AuthenticatedRequest } from "../auth/jwt-auth.guard";
import { ListNotificationsQueryDto } from "./dto/list-notifications-query.dto";
import { MarkRelatedNotificationsReadDto } from "./dto/mark-related-notifications-read.dto";
import { BroadcastNotificationDto } from "./dto/broadcast-notification.dto";
import { NotificationsService } from "./notifications.service";

@Controller("notifications")
@UseGuards(JwtAuthGuard)
export class NotificationsController {
	constructor(private readonly notifications: NotificationsService) {}

	@Get()
	list(@Query() query: ListNotificationsQueryDto, @Req() request: AuthenticatedRequest) {
		return this.notifications.list(request.user, query);
	}

	@Get("unread-count")
	unreadCount(@Req() request: AuthenticatedRequest) {
		return this.notifications.unreadCount(request.user);
	}

	@Patch(":notificationId/read")
	markRead(@Param("notificationId", ParseUUIDPipe) id: string, @Req() request: AuthenticatedRequest) {
		return this.notifications.markRead(id, request.user);
	}

	@Post("read-all")
	markAllRead(@Req() request: AuthenticatedRequest) {
		return this.notifications.markAllRead(request.user);
	}

	@Post("read-related")
	markRelatedRead(@Body() dto: MarkRelatedNotificationsReadDto, @Req() request: AuthenticatedRequest) {
		return this.notifications.markRelatedRead(dto, request.user);
	}

	@Post("broadcast")
	broadcast(@Body() dto: BroadcastNotificationDto, @Req() request: AuthenticatedRequest) {
		return this.notifications.broadcast(dto, request.user);
	}
}
