/** Residential types from spec 10, plus the proposed commercial types. */
export const PROPERTY_TYPES = [
  { code: "house", label: "House", category: "residential" },
  { code: "townhouse", label: "Townhouse", category: "residential" },
  { code: "condo", label: "Condo", category: "residential" },
  { code: "duplex", label: "Duplex", category: "residential" },
  { code: "apartment_building", label: "Apartment Building", category: "residential" },
  { code: "student_housing", label: "Student Housing", category: "residential" },
  { code: "vacation_rental", label: "Vacation Rental", category: "residential" },
  { code: "manufactured_housing", label: "Manufactured Housing", category: "residential" },
  { code: "office", label: "Office", category: "commercial" },
  { code: "retail", label: "Retail", category: "commercial" },
  { code: "warehouse", label: "Warehouse", category: "commercial" },
  { code: "mixed_use", label: "Mixed Use", category: "commercial" },
] as const;
