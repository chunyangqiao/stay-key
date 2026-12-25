import { z } from "zod";

export const syncRevisionSchema = z.number().int().nonnegative();
export const authRevisionSchema = z.number().int().nonnegative();
