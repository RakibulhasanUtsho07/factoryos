import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import {
  Type,
} from 'class-transformer';

import {
  BUSINESS_FEEDBACK_SUBJECT_TYPES,
} from './create-business-feedback.dto';

import type {
  BusinessFeedbackSubjectType,
} from './create-business-feedback.dto';

export class ListBusinessFeedbackDto {
  @IsOptional()
  @IsIn(BUSINESS_FEEDBACK_SUBJECT_TYPES)
  subject_type?: BusinessFeedbackSubjectType;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  feedback_type?: string;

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
