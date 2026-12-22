// The checks that everything the AI sends has to pass. Numbers out of range are pulled back into it.
import { z } from "zod";

z.config({ jitless: true }); // the page forbids code made from text, which zod would otherwise try

export const clamped = (min: number, max: number) =>
  z.number().transform((n) => Math.min(max, Math.max(min, n)));
export const vec3 = (min: number, max: number) =>
  z.tuple([clamped(min, max), clamped(min, max), clamped(min, max)]);
export const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
