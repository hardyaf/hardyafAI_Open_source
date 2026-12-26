import {websiteTools} from "./website-tools.ts";
import {documentFileTools} from "./document-files.ts";
import {displayToolDescriptors} from "../display/tools.ts";
import { contactsToolDescriptors } from "../domains/contacts/index.ts";
import { documentsToolDescriptors } from "../domains/documents/index.ts";
import { listTools,googleTools,memoryTools,scheduleTools,fitbitTools } from "../domains/native-domains.ts";
import { receiptTools } from "./receipts-bridge.ts";
import { nativeToolName } from "./common.ts";
import type { DomainTool } from "./common.ts";

const operation={type:"string",pattern:"^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$"};
const sharedTools:DomainTool[]=[
  {name:"household_notify_member",capability:"notifications.write",effect:"write",
    description:"Queue a short private Hardy Home app alert to one household member by exact name or ID. Sender comes from the signed turn. Queued does not confirm the phone displayed it. Use only for an immediate alert.",
    inputSchema:{type:"object",additionalProperties:false,required:["member","message"],
      properties:{member:{type:"string",minLength:1,maxLength:100},message:{type:"string",minLength:1,maxLength:400}}}},
  {
    name: "household_bank", capability: "receipts", effect: "read",
    description: "List the signed speaker's accounts or read balances and transactions for an entitled account. An administrator can prepare a bank connection in their private chat. Connect tells the owner where to open consent and never returns a bank sign-in URL or secret. For balances pass the listed connectionId. For transactions pass connectionId, accountId, and inclusive YYYY-MM-DD from/to dates. Set refresh false for subsequent result pages. Positive amounts are outflows; pending entries and an empty or initializing history do not prove payment. Use posted bank rows as evidence alongside the bill; keep ambiguous matches as suggestions.",
    inputSchema: { type: "object", additionalProperties: false, required: ["action"],
      properties: { action: { enum: ["connect", "accounts", "balances", "transactions"] },
        label: { type: "string", minLength: 1, maxLength: 120 }, connectionId: { type: "string", maxLength: 128 },
        accountId: { type: "string", maxLength: 256 }, from: { type: "string", format: "date" },
        to: { type: "string", format: "date" }, refresh: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100 }, offset: { type: "integer", minimum: 0 } } },
  },
  {name:"receipts.household_read",capability:"receipts",effect:"read",description:"Read the existing app household-finance ledger across chats, or one capture with its saved OCR and original/extraction references. This is the same ledger the phone and web app display.",inputSchema:{type:"object",additionalProperties:false,properties:{captureId:{type:"string",format:"uuid"},offset:{type:"integer",minimum:0},limit:{type:"integer",minimum:1,maximum:200}},required:[]}},
  {name:"receipts.household_write",capability:"receipts",effect:"write",description:"Create, edit or remove an existing household-finance ledger entry for an authorized signed speaker. No OCR, separate review screen or later prompt is required. summary supplies vendor/date/currency/totalMinor; optional sourceArtifactId replaces the original reference and ocr corrects saved text. Earlier record contents are saved as an editable document version. This edits the existing ledger, without adding a bills or payment pipeline.",inputSchema:{type:"object",additionalProperties:false,properties:{captureId:{type:"string",format:"uuid"},action:{type:"string",enum:["save","remove"]},summary:{type:"object",additionalProperties:false,properties:{vendor:{type:"string",minLength:1,maxLength:180},date:{type:"string",format:"date"},currency:{type:"string",pattern:"^[A-Z]{3}$"},totalMinor:{type:"integer"}},required:["vendor","date","currency","totalMinor"]},sourceArtifactId:{type:"string",pattern:"^artifact-[a-f0-9]{64}$"},ocr:{type:"string",maxLength:200000},state:{type:"string",enum:["uploaded","review","filed","uplift_intake"]}},required:[]}},
  {name:"diagnostics.system_status",capability:"diagnostics",effect:"read",description:"Inspect Fitbit profile bindings, Google Health link status, guest units and radio, system health, Gateway, Strata, credentials, image worker, tunnel, review services, CPU, GPUs, disk, models, queue and connection counts, recent delivery failures and tool outcomes. Use schedule_get for live and prior runs. Read-only private diagnostics.",
    inputSchema:{type:"object",additionalProperties:false,properties:{},required:[]}},
  {name:"effects.inspect",capability:"effects",effect:"read",description:"Read this profile/conversation's durable tool-effect receipt before recovering an uncertain operation. Does not replay or undo work.",
    inputSchema:{type:"object",additionalProperties:false,required:["operationId"],properties:{operationId:operation}}},
  {name:"diagnostics.evidence",capability:"diagnostics",effect:"read",description:"Read redacted task/effect/version evidence in the private owner conversation directly, or in another explicitly authorized diagnostic task. The owner needs no mode switch or question form. No raw transcripts, credential reads, shell, repair, replay or configuration changes.",
    inputSchema:{type:"object",additionalProperties:false,properties:{targetSubmissionId:{type:"string",minLength:1,maxLength:128},targetRunId:{type:"string",minLength:1,maxLength:128}},required:[]}},
];
export type CatalogTool=DomainTool & {nativeName:string;domain:string};
export const domainCatalog:CatalogTool[]=[...websiteTools,...documentFileTools,...contactsToolDescriptors,...documentsToolDescriptors,...listTools,...googleTools,...memoryTools,...scheduleTools,...receiptTools,...displayToolDescriptors,...fitbitTools,...sharedTools]
  .map(value=>{
    const tool=value as DomainTool;
    const domain=(tool.capability??tool.name).split(".")[0];
    const inputSchema=tool.effect==="write"?{...tool.inputSchema,
      required:(Array.isArray(tool.inputSchema.required)?tool.inputSchema.required:[]).filter(value=>value!=="operationId"),
      properties:{...(tool.inputSchema.properties as Record<string,unknown>),
        operationId:{type:"string",pattern:"^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$",description:"Optional stable operation key; application derives one from the admitted source and business arguments when omitted."},
        outcomeId:{type:"string",pattern:"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",description:"Optional declared task outcome served by this action; omit when exactly one outcome matches."}}}:tool.inputSchema;
    return {...tool,inputSchema,domain,nativeName:tool.name.startsWith("household_")?tool.name:nativeToolName(tool.name)};
  });
if(new Set(domainCatalog.map(tool=>tool.nativeName)).size!==domainCatalog.length)throw Error("duplicate_domain_tool_name");
