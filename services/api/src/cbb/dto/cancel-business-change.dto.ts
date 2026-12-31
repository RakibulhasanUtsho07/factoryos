import {
  IsIn,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CancelBusinessChangeDto {
  @IsIn(['PENDING', 'APPROVED'])
  expected_status!: 'PENDING' | 'APPROVED';

  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  reason!: string;
}
