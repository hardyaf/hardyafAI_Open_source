export type { GoogleBodyWindow, GoogleMessageReadInput } from "./message-read.ts";
import type { NativeDomainContext } from "../native-contracts.ts";

export const householdCalendarConnectionId = "household-calendar";
export const memberAgendaConnectionId = "my-calendar";

export interface ConnectedGooglePort {
  gog?(service:"gmail"|"calendar",connectionId:string,argv:string[],writable:boolean,context:NativeDomainContext,binary?:string,files?:import("../../domain-runtime/gog-runner.ts").GogFiles):Promise<unknown>;
  website?: import("../../domain-runtime/website-tools.ts").WebsitePort;
  fitbitEntry?(args:unknown,context:NativeDomainContext):Promise<unknown>;
  fitbitStats?(args:unknown,context:NativeDomainContext):Promise<unknown>;
  bank?(args: unknown, context: NativeDomainContext): Promise<unknown>;
  write?(connectionId:string,tool:string,args:unknown,context:NativeDomainContext):Promise<unknown>;
  writeDefaultEmail?(tool:string,args:unknown,context:NativeDomainContext):Promise<unknown>;
  list(context: NativeDomainContext, service?: "calendar"|"gmail", catalogView?: boolean): Promise<unknown>;
  readDefaultEmail(tool: string, args: unknown, context: NativeDomainContext): Promise<unknown>;
  read(connectionId: string, tool: string, args: unknown, context: NativeDomainContext): Promise<unknown>;
}
