import { z } from "zod";

const portSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(65535));
export function apiPort(env: NodeJS.ProcessEnv) {
  const result = portSchema.safeParse(env.API_PORT ?? "3001");
  if (!result.success)
    throw new Error("API_PORT must be a decimal integer between 1 and 65535");
  return result.data;
}
