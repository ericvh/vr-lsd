// Shows whether the sandbox holds on this computer, then makes every kind of model.
import { ModelSchema } from "../shared/models.ts";
import { compare, probe } from "./probe.ts";
import { SANDBOX } from "./sandbox.ts";
import { findBlender, openWorkshop } from "./workshop.ts";

const blender = await findBlender();
if (!blender) {
  console.error("Blender was not found.");
  process.exit(1);
}
console.log(`Blender: ${blender}`);
let broken = 0;
if (SANDBOX) broken = compare(await probe(blender, null), await probe(blender, SANDBOX), console.log);
else console.log("There is no sandbox on this kind of computer, only on a Mac.");
const workshop = openWorkshop(blender);
for (const make of ["tree", "rock", "mountain"]) {
  const started = performance.now();
  try {
    const file = await workshop.make(ModelSchema.parse({ make }), new AbortController().signal);
    console.log(`ok   make a ${make}: ${Math.round(file.length / 1024)} KB in ${((performance.now() - started) / 1000).toFixed(1)}s`);
  } catch (error) {
    broken++;
    console.log(`BAD  make a ${make}: ${error instanceof Error ? error.message : error}`);
  }
}
console.log(broken ? `${broken} checks failed.` : "Everything checked is as it should be.");
process.exit(broken ? 1 : 0);
