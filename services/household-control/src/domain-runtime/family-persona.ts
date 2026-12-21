import { constants } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

// Linux O_PATH. Node does not expose this flag. Ancestors can be search-only.
const linuxPathOnly = 0o10000000;
const directoryFlags = linuxPathOnly | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

async function readGuidance(filename: string): Promise<string> {
  if (process.platform !== "linux" || !path.isAbsolute(filename)) throw new Error("family_workspace_unavailable");
  const parts = filename.split("/").filter(Boolean);
  // The workshop can rename its own directories. Walk pinned directory descriptors.
  let parent = await open("/", directoryFlags);
  try {
    for (const part of parts.slice(0, -1)) {
      const next = await open("/proc/self/fd/" + parent.fd + "/" + part, directoryFlags);
      await parent.close();
      parent = next;
    }
    const file = await open("/proc/self/fd/" + parent.fd + "/" + parts.at(-1), fileFlags);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32 * 1024) throw new Error("family_guidance_invalid");
      const data = Buffer.alloc(stat.size + 1);
      let used = 0;
      while (used < data.length) {
        const { bytesRead } = await file.read(data, used, data.length - used, used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      if (used !== stat.size || stat.ctimeMs !== (await file.stat()).ctimeMs) throw new Error("family_guidance_changed");
      return new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0,used)).trim();
    } finally { await file.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  } finally { await parent.close(); }
}

export async function familyInstructions(dataRoot: string | undefined, { id: speakerId }: { id: string }, householdVault?: string) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(speakerId)) throw new Error("family_member_invalid");
  const files: { path: string; body: string }[] = [];
  if (dataRoot) {
    const home = path.join(dataRoot, "system", "opt", "jarvis-data", "family");
    const soul = "members/" + speakerId + "/SOUL.md";
    for (const file of ["CORE.md", "SHARING.md", "members/" + speakerId + "/SOUL.md", "members/" + speakerId + "/USER.md"]) {
      const note = await readGuidance(path.join(home, file));
      if (note) files.push({path:file,body:note});
    }
    const memberNote = files.find(file => file.path === soul)?.body;
    const link = memberNote?.match(/^\[Member wiki\]\(([^)\r\n]+)\)\s*$/m)?.[1];
    if (householdVault && link && link.endsWith(".md") && link.split("/").every(part => /^[\p{L}\p{N}_-][\p{L}\p{N}._ -]*$/u.test(part))) {
      try {
        const body = await readGuidance(path.join(householdVault, link));
        if (body) files.push({path:"household-knowledge/" + link,body});
      } catch (error) {
        // A large or unavailable optional page can still be requested with the paginated memory tool.
        if (!(error instanceof Error) || !(["family_guidance_invalid","family_guidance_changed"].includes(error.message)
          || ["EACCES","ELOOP","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))) throw error;
      }
    }
  }
  return {files, instructions:[JSON.stringify({speakerId}), ...files.map(file => file.body)].join("\n\n")};
}

// The installed-state verifier reads the same assembled text as the provider hook.
export async function familyPersona(dataRoot: string | undefined, actor: { id: string }, householdVault?: string) {
  return (await familyInstructions(dataRoot,actor,householdVault)).instructions;
}
