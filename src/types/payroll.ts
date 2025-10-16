import { z } from 'zod';

// Workday Payroll Data Types
export const WorkdayEmployeeSchema = z.object({
  employeeId: z.string(),
  workerId: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().email(),
  department: z.string(),
  costCenter: z.string().optional(),
  position: z.string(),
  hireDate: z.string(),
  terminationDate: z.string().optional(),
  status: z.enum(['Active', 'Terminated', 'Leave']),
});

export const WorkdayPayrollItemSchema = z.object({
  employeeId: z.string(),
  payPeriodStart: z.string(),
  payPeriodEnd: z.string(),
  payDate: z.string(),
  grossPay: z.number(),
  netPay: z.number(),
  regularHours: z.number().optional(),
  overtimeHours: z.number().optional(),
  earnings: z.array(z.object({
    type: z.string(),
    amount: z.number(),
    description: z.string().optional(),
  })),
  deductions: z.array(z.object({
    type: z.string(),
    amount: z.number(),
    description: z.string().optional(),
  })),
  taxes: z.array(z.object({
    type: z.string(),
    amount: z.number(),
    description: z.string().optional(),
  })),
});

export const WorkdayPayrollBatchSchema = z.object({
  batchId: z.string(),
  payPeriodStart: z.string(),
  payPeriodEnd: z.string(),
  payDate: z.string(),
  employees: z.array(WorkdayEmployeeSchema),
  payrollItems: z.array(WorkdayPayrollItemSchema),
  totalGrossPay: z.number(),
  totalNetPay: z.number(),
  employeeCount: z.number(),
});

// NetSuite Journal Entry Types
export const NetSuiteJournalLineSchema = z.object({
  account: z.string(), // Account ID or name
  debit: z.number().optional(),
  credit: z.number().optional(),
  department: z.string().optional(),
  class: z.string().optional(),
  location: z.string().optional(),
  memo: z.string().optional(),
  entity: z.string().optional(), // Employee ID
});

export const NetSuiteJournalEntrySchema = z.object({
  tranId: z.string().optional(),
  tranDate: z.string(),
  postingPeriod: z.string().optional(),
  subsidiary: z.string().optional(),
  currency: z.string().default('USD'),
  memo: z.string(),
  lines: z.array(NetSuiteJournalLineSchema),
});

// Mapping Configuration Types
export const AccountMappingSchema = z.object({
  workdayType: z.string(),
  netsuiteAccount: z.string(),
  isDebit: z.boolean(),
  description: z.string().optional(),
});

export const DepartmentMappingSchema = z.object({
  workdayDepartment: z.string(),
  netsuiteDepartment: z.string(),
  netsuiteClass: z.string().optional(),
  netsuiteLocation: z.string().optional(),
});

export const IntegrationConfigSchema = z.object({
  accountMappings: z.array(AccountMappingSchema),
  departmentMappings: z.array(DepartmentMappingSchema),
  defaultAccounts: z.object({
    payrollLiability: z.string(),
    payrollExpense: z.string(),
    cashAccount: z.string(),
  }),
  settings: z.object({
    batchSize: z.number().default(100),
    maxRetries: z.number().default(3),
    enableAuditLog: z.boolean().default(true),
    autoPost: z.boolean().default(false),
  }),
});

// Export types
export type WorkdayEmployee = z.infer<typeof WorkdayEmployeeSchema>;
export type WorkdayPayrollItem = z.infer<typeof WorkdayPayrollItemSchema>;
export type WorkdayPayrollBatch = z.infer<typeof WorkdayPayrollBatchSchema>;
export type NetSuiteJournalLine = z.infer<typeof NetSuiteJournalLineSchema>;
export type NetSuiteJournalEntry = z.infer<typeof NetSuiteJournalEntrySchema>;
export type AccountMapping = z.infer<typeof AccountMappingSchema>;
export type DepartmentMapping = z.infer<typeof DepartmentMappingSchema>;
export type IntegrationConfig = z.infer<typeof IntegrationConfigSchema>;

// API Response Types
export interface WorkdayApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  totalCount?: number;
  hasMore?: boolean;
}

export interface NetSuiteApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  internalId?: string;
}

// Sync Status Types
export interface SyncStatus {
  id: string;
  startTime: Date;
  endTime?: Date;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  recordsProcessed: number;
  recordsSuccessful: number;
  recordsFailed: number;
  errors: string[];
  summary?: {
    totalGrossPay: number;
    totalNetPay: number;
    employeeCount: number;
    journalEntriesCreated: number;
  };
}