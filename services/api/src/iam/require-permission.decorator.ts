import { SetMetadata } from '@nestjs/common';

export const REQUIRED_PERMISSION_KEY = 'required_permission';

export const RequirePermission = (...permissions: string[]) => {
  const normalized = [...new Set(
    permissions
      .filter((permission): permission is string => typeof permission === 'string')
      .map((permission) => permission.trim())
      .filter((permission) => permission.length > 0),
  )];
  if (normalized.length === 0) {
    throw new Error('RequirePermission needs at least one non-empty permission.');
  }
  return SetMetadata(
    REQUIRED_PERMISSION_KEY,
    normalized.length === 1 ? normalized[0] : normalized,
  );
};
