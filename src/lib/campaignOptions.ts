// Shared option lists for the Campaign Creation Center.
// Multiple business categories and languages are supported per campaign.

export interface CategoryOption {
  value: string;
  label: string;
}

export const MULTIPLE_CATEGORIES: CategoryOption[] = [
  { value: 'restaurant', label: 'Restaurants' },
  { value: 'cafe', label: 'Cafes' },
  { value: 'hotel', label: 'Hotels' },
  { value: 'shop', label: 'Shops' },
  { value: 'real_estate', label: 'Real estate agencies' },
  { value: 'clinic', label: 'Clinics' },
  { value: 'gym', label: 'Gyms' },
  { value: 'salon', label: 'Salons' },
  { value: 'construction', label: 'Construction companies' },
  { value: 'professional', label: 'Professional services' },
  { value: 'local', label: 'Local businesses' },
  { value: 'other', label: 'Other companies' },
];

export const MULTIPLE_LABELS: Record<string, string> = Object.fromEntries(
  MULTIPLE_CATEGORIES.map((c) => [c.value, c.label]),
);

export const LANGUAGE_OPTIONS = [
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'Français' },
  { value: 'ar', label: 'العربية' },
];
