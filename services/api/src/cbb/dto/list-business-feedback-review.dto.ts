import {
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

import {
  Type,
} from 'class-transformer';

export const BUSINESS_FEEDBACK_REVIEW_STATUSES = [
  'OPEN',
  'ACKNOWLEDGED',
  'IN_PROGRESS',
  'RESOLVED',
  'DISMISSED',
] as const;

export type BusinessFeedbackReviewStatus =
  (typeof BUSINESS_FEEDBACK_REVIEW_STATUSES)[number];

export class ListBusinessFeedbackReviewDto {
  @IsOptional()
  @IsIn(BUSINESS_FEEDBACK_REVIEW_STATUSES)
  status?: BusinessFeedbackReviewStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  offset = 0;
}

export class ListBusinessFeedbackReviewHistoryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  offset = 0;
}
