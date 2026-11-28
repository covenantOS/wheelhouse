/**
 * The wire between the server's secret tools and the desktop secret broker lives in
 * `@t3tools/contracts` (`SecretJob`, `SecretJobResult`, `SECRET_JOB_ROUTES`). Server code that
 * builds a job leaves the id to the queue.
 */
import type { SecretJob } from "@t3tools/contracts";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type SecretJobInput = DistributiveOmit<SecretJob, "id">;
