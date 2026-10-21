import { createFileRoute } from "@tanstack/react-router";
import { handleApi } from "@/lib/core/http.server";
const handler = ({ request }: { request: Request }) => handleApi(request);
export const Route = createFileRoute("/api/v3/$")({ server: { handlers: { GET: handler, POST: handler, DELETE: handler } } });
