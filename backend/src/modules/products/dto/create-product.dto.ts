import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsPositive, IsString, Matches, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { MeasureMode, ProductTracking, ProductType, UnitOperation } from '@prisma/client';
import { OptionalText, Text } from '../../../common/dto.js';
import { STOCK_ACCOUNTS } from '../../../common/stock-account.js';
import { TAX_GROUP_KEYS } from '../../accounting/household.rules.js';

export class UnitConversionDto {
  @Text(30) unitName!: string;
  @IsOptional() @IsEnum(UnitOperation) operation?: UnitOperation;
  @IsOptional() @IsNumber() factor?: number;
  @IsNumber() @IsPositive() ratioToBaseUnit!: number;
  @IsNumber() @Min(0) price!: number;
  @IsOptional() @IsNumber() @Min(0) wholesalePrice?: number;
  @IsOptional() @IsNumber() @Min(0) dropshipPrice?: number;
}

export class ProductImageDto {
  @OptionalText(60) id?: string;
  // data: URL (resized by the frontend) until file uploads exist, or a storage URL.
  @IsString() @Matches(/^(data:image\/(png|jpeg|webp);base64,|https?:\/\/)/, { message: 'Ảnh phải là PNG/JPEG/WebP hoặc đường dẫn' }) url!: string;
  @Text(200) name!: string;
  @IsInt() @Min(0) width!: number;
  @IsInt() @Min(0) height!: number;
}

/** The whole product as the form saves it; PUT replaces every field, unit list and image list. */
export class CreateProductDto {
  @Text(200) name!: string;
  @IsEnum(ProductType) type!: ProductType;
  @Text(30) baseUnit!: string;
  @IsOptional() @IsEnum(MeasureMode) measureMode?: MeasureMode;

  @OptionalText(60) crossRefCode?: string;
  /** Mã vạch; null = bỏ mã vạch, không gửi = giữ mã đang lưu. */
  @IsOptional() @ValidateIf((o: CreateProductDto) => o.barcode !== null) @Matches(/^[\x21-\x7E]{3,50}$/, { message: 'Mã vạch dài 3 đến 50 ký tự, gồm chữ không dấu, số và ký hiệu, không có khoảng trắng' }) barcode?: string | null;
  @OptionalText(60) categoryId?: string;
  @OptionalText(60) defaultWarehouseId?: string;

  @IsOptional() @IsNumber() @Min(0) minStock?: number;
  @IsOptional() @IsNumber() @Min(0) vatRate?: number;
  @IsOptional() @IsInt() @Min(0) warrantyMonths?: number;
  @OptionalText(100) origin?: string;

  @IsOptional() @IsNumber() @Min(0) retailPrice?: number;
  @IsOptional() @IsNumber() @Min(0) wholesalePrice?: number;
  @IsOptional() @IsNumber() @Min(0) dropshipPrice?: number;
  /** Giá bán tối thiểu theo ĐVT chính; 0 = không giới hạn. */
  @IsOptional() @IsNumber() @Min(0) minPrice?: number;

  @OptionalText(1000) purchaseNote?: string;
  @OptionalText(1000) saleNote?: string;
  @OptionalText(5000) description?: string;

  // Bốn mục dưới: không gửi (file Excel cũ, màn hình khác) thì giữ giá trị đang lưu.
  /** Tên gọi khác để tìm. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(100, { each: true }) aliases?: string[];
  /** Tài khoản kho; null = theo tính chất hàng hoá. Đổi cần quyền accounting.manage_account. */
  @IsOptional() @ValidateIf((o: CreateProductDto) => o.stockAccount !== null) @IsIn(STOCK_ACCOUNTS, { message: 'Tài khoản kho phải là 152, 153, 155 hoặc 156' }) stockAccount?: string | null;
  /** Ngành nghề tính thuế của hộ kinh doanh; null = theo loại hàng. */
  @IsOptional() @ValidateIf((o: CreateProductDto) => o.taxGroup !== null) @IsIn(TAX_GROUP_KEYS, { message: 'Ngành nghề tính thuế không hợp lệ' }) taxGroup?: string | null;
  @IsOptional() @IsEnum(ProductTracking) trackMode?: ProductTracking;

  @IsOptional() @IsBoolean() isSellable?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;

  @IsOptional() @ValidateNested({ each: true }) @Type(() => UnitConversionDto) unitConversions?: UnitConversionDto[];
  @IsOptional() @ValidateNested({ each: true }) @Type(() => ProductImageDto) images?: ProductImageDto[];
}

export class ProductImportRowDto {
  /** Số dòng trong file Excel. */
  @IsInt() @Min(1) row!: number;
  /** Cập nhật mặt hàng này; trống = thêm mới (mã cấp khi lưu). */
  @OptionalText(60) id?: string;
  /** The row as the frontend parsed it; checked here row by row (CreateProductDto) so one bad row cannot fail the file. */
  @IsObject() data!: Record<string, unknown>;
}

/** Nhập hàng hoá từ Excel (Pha 1.9): dryRun = xem trước, nothing is saved. */
export class ProductImportDto {
  @IsOptional() @IsBoolean() dryRun?: boolean;
  @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => ProductImportRowDto) rows!: ProductImportRowDto[];
}

export class ActiveDto {
  @IsBoolean() isActive!: boolean;
}

export class BomLineDto {
  @Text(60) componentId!: string;
  @IsNumber() @IsPositive() quantityPerUnit!: number;
}

export class BomReplacementDto {
  @Text(60) finishedProductId!: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => BomLineDto) lines!: BomLineDto[];
}

/** Định mức: each listed finished product gets exactly these lines (others are untouched). */
export class BomImportDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => BomReplacementDto) replacements!: BomReplacementDto[];
}
