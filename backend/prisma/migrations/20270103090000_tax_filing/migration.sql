-- Đợt 12: xuất file tờ khai cho HTKK. Nơi nộp tờ khai (phường/xã, cơ quan thuế, người ký); chỉ thêm một cột có thể trống.
ALTER TABLE "CompanyInfo" ADD COLUMN "taxFiling" JSONB;
