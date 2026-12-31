import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

const PROPOSED_STATES = [
  'VERIFIED',
  'INFERRED',
  'PROPOSED',
  'CONFLICTING',
  'STALE',
] as const;

export class CreateFeedbackChangeProposalDto {
  @IsString()
  @MaxLength(100)
  proposal_type!: string;

  @IsOptional()
  @IsIn(PROPOSED_STATES)
  proposed_state?: (typeof PROPOSED_STATES)[number] | null;

  @IsOptional()
  @IsObject()
  proposed_payload?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string | null;
}
