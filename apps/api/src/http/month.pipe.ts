import { BadRequestException, type PipeTransform } from '@nestjs/common';
import { isMonth } from '@business-software/shared';

/** A month in the path (`2026-11`); anything else is a 400 the screen can show. */
export class MonthPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!isMonth(value)) {
      throw new BadRequestException({ code: 'invalid_body', fields: { month: 'invalid' } });
    }
    return value;
  }
}
