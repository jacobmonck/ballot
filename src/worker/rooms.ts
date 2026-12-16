import { generateKey, generateRoomCode } from "./code";

// Tries at drawing an unused code. With 729 million codes, more than one is already rare.
const MAX_CODE_ATTEMPTS = 8;

// Sets up an empty room. Codes are random, so a collision just means drawing again.
export async function claimRoom(env: Env): Promise<{ code: string; hostKey: string } | null> {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const code = generateRoomCode();
    const hostKey = generateKey();
    if (await env.ROOM.getByName(code).claim(code, hostKey, generateKey())) return { code, hostKey };
  }
  return null;
}
