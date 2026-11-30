import { IsNotEmpty, IsOptional, IsString, IsUUID, Matches } from "class-validator";

export class ReportQueryDto {
	@IsOptional()
	@IsUUID()
	classId?: string;

	@IsString()
	@IsNotEmpty()
	@Matches(/^\d{4}-\d{2}-\d{2}$/)
	from!: string;

	@IsString()
	@IsNotEmpty()
	@Matches(/^\d{4}-\d{2}-\d{2}$/)
	to!: string;
}
