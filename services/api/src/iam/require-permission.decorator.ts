import { SetMetadata } from '@nestjs/common';

export const REQUIRED_PERMISSION_KEY = 'required_permission';

export const RequirePermission = (...permissions: string[]) =>
  SetMetadata(
    REQUIRED_PERMISSION_KEY,
    permissions.length === 1 ? permissions[0] : [...new Set(permissions.filter((permission) => permission.trim().length > 0))],
  );