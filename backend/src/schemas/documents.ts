import { z } from 'zod';

export const documentTypeSchema = z.enum(['invoice', 'lease', 'market_report']);
export type DocumentType = z.infer<typeof documentTypeSchema>;

export interface FieldDefinition {
  field: string;
  type: 'string' | 'date' | 'money' | 'number' | 'percent';
}

export const EXPECTED_FIELDS_BY_TYPE: Record<DocumentType, FieldDefinition[]> = {
  invoice: [
    { field: 'invoice_number', type: 'string' },
    { field: 'issue_date', type: 'date' },
    { field: 'due_date', type: 'date' },
    { field: 'vendor_name', type: 'string' },
    { field: 'total_amount', type: 'money' },
  ],
  lease: [
    { field: 'tenant_name', type: 'string' },
    { field: 'monthly_rent', type: 'money' },
    { field: 'security_deposit', type: 'money' },
    { field: 'lease_start', type: 'date' },
    { field: 'term_months', type: 'number' },
  ],
  market_report: [
    { field: 'report_quarter', type: 'string' },
    { field: 'market_area', type: 'string' },
    { field: 'vacancy_rate', type: 'percent' },
    { field: 'average_rent_1br', type: 'money' },
    { field: 'year_over_year_rent_growth', type: 'percent' },
    { field: 'median_household_income', type: 'money' },
  ],
};

export const llmFieldOutputSchema = z.object({
  fieldKey: z.string().min(1),
  found: z.boolean(),
  value: z
    .union([z.string(), z.number(), z.null()])
    .transform((v) => (v === null ? null : String(v))),
  evidenceQuote: z
    .string()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  missingReason: z
    .string()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
});

export const llmExtractionOutputSchema = z.object({
  fields: z.array(llmFieldOutputSchema),
});

export type LlmFieldOutput = z.infer<typeof llmFieldOutputSchema>;
export type LlmExtractionOutput = z.infer<typeof llmExtractionOutputSchema>;
