import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsOptional, IsString, IsUUID, Length } from "class-validator";

export class BroadcastNotificationDto {
	@IsOptional()
	@IsUUID()
	classId?: string;

	@IsOptional()
	@IsArray()
	@ArrayMinSize(1)
	@ArrayUnique()
	@ArrayMaxSize(500)
	@IsUUID("all", { each: true })
	childIds?: string[];

	@Transform(({ value }) => typeof value === "string" ? value.trim() : value)
	@IsString()
	@Length(1, 200)
	title!: string;

	@Transform(({ value }) => typeof value === "string" ? value.trim() : value)
	@IsString()
	@Length(1, 5000)
	content!: string;
}
