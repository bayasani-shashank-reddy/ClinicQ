import type { Role, StaffPermission } from '@clinicq/shared';

export interface AuthUser {
  sub: string;
  role: Role;
  clinicId: string | null;
  permissions: Partial<Record<StaffPermission, boolean>>;
}

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      user?: AuthUser;
      validatedQuery?: unknown;
      rawBody?: Buffer;
    }
  }
}
