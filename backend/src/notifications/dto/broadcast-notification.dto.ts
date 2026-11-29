import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayUnique, IsArray, IsOptional, IsString, IsUUID, Length } from "class-validator";

export class BroadcastNotificationDto {
	@IsUUID()
	classId!: string;

	@IsOptional()
	@IsArray()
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
