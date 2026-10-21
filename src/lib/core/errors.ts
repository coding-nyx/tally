export class AppError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
export function fail(code: string, message: string, status = 400, details?: unknown): never {
  throw new AppError(code, message, status, details);
}
export function notFound(what: string): never {
  throw new AppError("not_found", `${what} not found.`, 404);
}
