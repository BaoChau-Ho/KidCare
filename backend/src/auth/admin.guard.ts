import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { AuthenticatedRequest } from './jwt-auth.guard';

@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request =
      context.switchToHttp().getRequest<AuthenticatedRequest>();

    // Nếu guard bị gắn mà thiếu JwtAuthGuard đứng trước thì request.user không có: trả 403 thay vì TypeError (500).
    const user = request.user as AuthenticatedRequest['user'] | undefined;
    if (user?.role !== 'ADMIN') {
      throw new ForbiddenException({
        code: 'ADMIN_ONLY',
        message: 'Chỉ admin mới có quyền thực hiện thao tác này.',
      });
    }

    return true;
  }
}
