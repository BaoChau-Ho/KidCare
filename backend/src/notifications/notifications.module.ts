import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuthModule } from "../auth/auth.module";
import { AuditLogsModule } from "../audit-logs/audit-logs.module";
import { ChildParent } from "../children/child-parent.entity";
import { DomainEventsModule } from "../common/domain-events/domain-events.module";
import { HealthNotificationListener } from "./health-notification.listener";
import { DomainNotificationListener } from "./domain-notification.listener";
import { Notification } from "./notification.entity";
import { NotificationsController } from "./notifications.controller";
import { NotificationsService } from "./notifications.service";

@Module({
	imports: [AuthModule, AuditLogsModule, DomainEventsModule, TypeOrmModule.forFeature([Notification, ChildParent])],
	controllers: [NotificationsController],
	providers: [NotificationsService, HealthNotificationListener, DomainNotificationListener],
	exports: [NotificationsService],
})
export class NotificationsModule {}
