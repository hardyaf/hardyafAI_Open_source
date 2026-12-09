export type { GoogleBodyWindow, GoogleMessageReadInput } from "./message-read.ts";
import type { NativeDomainContext } from "../native-contracts.ts";

export const householdCalendarConnectionId = "household-calendar";
export const memberAgendaConnectionId = "my-calendar";

export interface ConnectedGooglePort {
  bank?(args: unknown, context: NativeDomainContext): Promise<unknown>;
  write?(connectionId:string,tool:string,args:unknown,context:NativeDomainContext):Promise<unknown>;
  writeDefaultEmail?(tool:string,args:unknown,context:NativeDomainContext):Promise<unknown>;
  list(context: NativeDomainContext, service?: "calendar"|"gmail"): Promise<unknown>;
  readDefaultEmail(tool: string, args: unknown, context: NativeDomainContext): Promise<unknown>;
  read(connectionId: string, tool: string, args: unknown, context: NativeDomainContext): Promise<unknown>;
}
