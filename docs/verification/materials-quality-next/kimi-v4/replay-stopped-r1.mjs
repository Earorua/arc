// Local diagnostic only. No credential, new authorization, database write or network.
import { replayStopped } from "./replay-stopped.mjs";

globalThis.fetch = async () => { throw new Error("No network during replay"); };
console.log(JSON.stringify(await replayStopped("r1"), null, 2));
