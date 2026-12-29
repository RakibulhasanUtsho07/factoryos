import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import {
  Type,
} from 'class-transformer';

export const BUSINESS_FEEDBACK_REVIEW_DECISIONS = [
  'ACKNOWLEDGED',
  'IN_PROGRESS',
  'RESOLVED',
  'DISMISSED',
] as const;

export type BusinessFeedbackReviewDecision =
  (typeof BUSINESS_FEEDBACK_REVIEW_DECISIONS)[number];

export class DecideBusinessFeedbackReviewDto {
  @IsIn(BUSINESS_FEEDBACK_REVIEW_DECISIONS)
  review_status!: BusinessFeedbackReviewDecision;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483646)
  expected_version!: number;

  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  decision_reason!: string;

  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  submitter_response?: string;
}
