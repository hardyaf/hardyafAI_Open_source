import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ConnectionsError, string } from "./contracts.ts";

const exec = promisify(execFile);
export const websiteOrigins = { github: "https://api.github.com", cloudflare: "https://api.cloudflare.com" } as const;
export type WebsiteProvider = keyof typeof websiteOrigins;
type Context = { current(): void; signal?: AbortSignal };
type Input = Record<string, unknown>;

function invalid(): never { throw new ConnectionsError("invalid_website_request", 400); }
function segment(value: unknown): string {
  const name = string(value, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) invalid();
  return name;
}
function repoName(value: unknown): string {
  const parts = string(value, 260).split("/");
  if (parts.length !== 2) invalid();
  return parts.map(segment).join("/");
}
function branchName(value: unknown): string {
  const name = string(value, 255);
  if (name.startsWith("-") || name === "HEAD") invalid();
  return name;
}
function commit(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{40}$/.test(value)) invalid();
  return value;
}
function deployment(row: any) {
  return row && { id: row.id, environment: row.environment, url: row.url, aliases: row.aliases,
    stage: row.latest_stage?.name, status: row.latest_stage?.status,
    revision: row.deployment_trigger?.metadata?.commit_hash, branch: row.deployment_trigger?.metadata?.branch };
}
function project(row: any) {
  return { name: row.name, url: row.subdomain && "https://" + row.subdomain, domains: row.domains,
    productionBranch: row.production_branch, repository: row.source?.config?.repo_name,
    repositoryOwner: row.source?.config?.owner, live: deployment(row.canonical_deployment) };
}

// Only a fresh bare repository runs in the credential service. Build scripts and Git hooks run in the workshop.
export async function transferWebsiteGit(input: Input, token: string, context: Context, origin = new URL("https://github.com")) {
  const repository = repoName(input.repository), branch = branchName(input.branch);
  const ref = "refs/heads/" + branch;
  const remote = origin.origin + "/" + repository + ".git";
  const dir = await mkdtemp(join(tmpdir(), "hardy-site-git-"));
  const env = { PATH: "/usr/bin:/bin", HOME: dir, LANG:"C", GIT_CONFIG_NOSYSTEM:"1", GIT_TERMINAL_PROMPT:"0",
    GIT_CONFIG_GLOBAL:"/dev/null", GIT_ALLOW_PROTOCOL:origin.protocol.slice(0,-1), GIT_CONFIG_COUNT:"1",
    GIT_CONFIG_KEY_0:"http."+origin.origin+"/.extraHeader",
    GIT_CONFIG_VALUE_0:"Authorization: Basic " + Buffer.from("x-access-token:" + token).toString("base64") };
  let sending = false;
  const git = async (...args: string[]) => {
    context.current();
    return exec("/usr/bin/git", ["-c","core.hooksPath=/dev/null","-c","http.followRedirects=false",...args],
      { cwd: dir, env, signal: context.signal, timeout: 180000 });
  };
  try {
    await git("check-ref-format", ref);
    await git("init", "--bare", ".");
    if (input.action === "checkout") {
      await git("fetch", "--no-tags", remote, ref + ":" + ref);
      await git("bundle", "create", "checkout.bundle", ref);
      const revision = (await git("rev-parse", ref)).stdout.trim();
      context.current();
      return { repository, branch, revision, bundle: (await readFile(join(dir, "checkout.bundle"))).toString("base64") };
    }
    if (input.action !== "push") invalid();
    const revision = commit(input.revision);
    if (typeof input.bundle !== "string" || !input.bundle) invalid();
    await writeFile(join(dir,"source.bundle"), Buffer.from(input.bundle, "base64"), {mode:0o600});
    await git("bundle", "unbundle", "source.bundle");
    if ((await git("cat-file", "-t", revision)).stdout.trim() !== "commit") invalid();
    context.current();
    sending = true;
    await git("push", "--porcelain", remote, revision + ":" + ref);
    const observed = (await git("ls-remote", "--refs", remote, ref)).stdout.split(/\s/)[0];
    if (observed !== revision) throw new Error("remote_changed");
    return { repository, branch, revision, verified: true };
  } catch(error) {
    if (error instanceof ConnectionsError) throw error;
    // Never surface Git process errors, environment, remote output or credential headers.
    throw new ConnectionsError(sending ? "website_push_check_remote_revision" : "website_git_transfer_failed",
      409, sending ? "unknown" : "not_sent");
  } finally { await rm(dir, {recursive:true, force:true}); }
}

export const websiteReads = ["connections","repositories","repository","branch","checkout","projects","project","deployments","deployment"];
export const websiteWrites = ["create_repository","push","create_project","rollback","add_domain"];
export async function callWebsiteProvider(provider: WebsiteProvider, account: string, token: string, input: Input,
  context: Context, request: typeof fetch = fetch, transfer = transferWebsiteGit): Promise<any> {
  const action = input.action;
  const page = Number(input.page ?? 1);
  if (!Number.isSafeInteger(page) || page < 1) invalid();
  async function api(path: string, body?: object) {
    context.current();
    const method = body === undefined ? "GET" : "POST";
    const uncertain = () => new ConnectionsError("website_provider_unavailable",503,method === "POST" ? "unknown" : "not_sent");
    let response, data;
    try {
      response = await request(websiteOrigins[provider] + path, {method, redirect:"error", signal:context.signal,
        headers: {Authorization:"Bearer " + token, "User-Agent":"Hardy-Home-Website-Publisher", Accept:"application/json",
          ...(body === undefined ? {} : {"Content-Type":"application/json"})},
        ...(body === undefined ? {} : {body:JSON.stringify(body)})});
      data = await response.json();
    } catch { throw uncertain(); }
    if (!response.ok || provider === "cloudflare" && data.success !== true) {
      const code = response.status;
      throw new ConnectionsError("website_provider_http_" + code, code === 401 || code === 403 ? 403 : code === 404 ? 404 : 409,
        code >= 500 && method === "POST" ? "unknown" : "not_sent");
    }
    try { context.current(); } catch(error) { if(method === "POST") throw uncertain(); throw error; }
    return provider === "cloudflare" ? data.result : data;
  }
  if (provider === "github") {
    const describe = (r: any) => ({repository:r.full_name, branch:r.default_branch, private:r.private, url:r.html_url});
    if (action === "repositories") return (await api("/user/repos?per_page=50&page="+page)).map(describe);
    if (action === "create_repository") {
      if (input.private !== undefined && typeof input.private !== "boolean") invalid();
      return describe(await api(input.organization ? "/orgs/"+segment(input.organization)+"/repos" : "/user/repos",
        {name:segment(input.name), private:input.private ?? true, auto_init:false}));
    }
    const repo = repoName(input.repository);
    if (action === "repository") return describe(await api("/repos/"+repo));
    if (action === "branch") {
      const row = await api("/repos/"+repo+"/branches/"+encodeURIComponent(branchName(input.branch)));
      return {repository:repo, branch:row.name, revision:row.commit.sha};
    }
    if (action === "checkout" || action === "push") return transfer(input,token,context);
    invalid();
  }
  if (!/^[a-f0-9]{32}$/i.test(account)) invalid();
  const root = "/client/v4/accounts/"+account+"/pages/projects";
  if (action === "projects") return (await api(root+"?per_page=25&page="+page)).map(project);
  const site = segment(input.project), target = root+"/"+site;
  if (action === "create_project") {
    const [owner, repo_name] = repoName(input.repository).split("/");
    const production_branch = branchName(input.branch);
    const build_config = {build_command:stringOrEmpty(input.buildCommand), destination_dir:stringOrEmpty(input.outputDirectory),
      root_dir:stringOrEmpty(input.rootDirectory)};
    return project(await api(root,{name:site,production_branch,build_config,source:{type:"github",config:{owner,repo_name,
      production_branch,production_deployments_enabled:true,preview_deployment_setting:"all"}}}));
  }
  if (action === "project") return project(await api(target));
  if (action === "deployments") return (await api(target+"/deployments?per_page=25&page="+page)).map(deployment);
  if (action === "deployment" || action === "rollback") {
    const path = target+"/deployments/"+segment(input.deploymentId);
    return deployment(action === "rollback" ? await api(path+"/rollback",{}) : await api(path));
  }
  if (action === "add_domain") {
    const name = string(input.domain,253);
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(name)) invalid();
    const result = await api(target+"/domains",{name});
    return {domain:result.name,status:result.status};
  }
  invalid();
}
function stringOrEmpty(v:unknown) { return v === undefined || v === "" ? "" : string(v,4096); }
