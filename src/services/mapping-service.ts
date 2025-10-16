import { logger } from '../utils/logger';
import {
  WorkdayPayrollBatch,
  WorkdayPayrollItem,
  NetSuiteJournalEntry,
  NetSuiteJournalLine,
  IntegrationConfig,
  AccountMapping,
  DepartmentMapping,
} from '../types/payroll';

export class MappingService {
  private config: IntegrationConfig;

  constructor(config: IntegrationConfig) {
    this.config = config;
  }

  /**
   * Transform Workday payroll batch to NetSuite journal entries
   */
  async transformPayrollBatch(payrollBatch: WorkdayPayrollBatch): Promise<NetSuiteJournalEntry[]> {
    try {
      logger.info('Starting payroll batch transformation', {
        batchId: payrollBatch.batchId,
        employeeCount: payrollBatch.employeeCount,
        totalGrossPay: payrollBatch.totalGrossPay,
      });

      const journalEntries: NetSuiteJournalEntry[] = [];

      // Create summary journal entry for the entire payroll
      const summaryEntry = await this.createSummaryJournalEntry(payrollBatch);
      journalEntries.push(summaryEntry);

      // Create detailed journal entries by department if configured
      if (this.config.settings.enableAuditLog) {
        const departmentEntries = await this.createDepartmentJournalEntries(payrollBatch);
        journalEntries.push(...departmentEntries);
      }

      logger.info('Completed payroll batch transformation', {
        batchId: payrollBatch.batchId,
        journalEntriesCreated: journalEntries.length,
      });

      return journalEntries;
    } catch (error) {
      logger.error('Failed to transform payroll batch', {
        batchId: payrollBatch.batchId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw error;
    }
  }

  /**
   * Create summary journal entry for the entire payroll batch
   */
  private async createSummaryJournalEntry(payrollBatch: WorkdayPayrollBatch): Promise<NetSuiteJournalEntry> {
    const lines: NetSuiteJournalLine[] = [];

    // Aggregate totals by earning/deduction type
    const aggregatedTotals = this.aggregatePayrollTotals(payrollBatch.payrollItems);

    // Create debit entries for expenses
    for (const [type, amount] of Object.entries(aggregatedTotals.earnings)) {
      const mapping = this.findAccountMapping(type, 'earning');
      if (mapping && amount > 0) {
        lines.push({
          account: mapping.netsuiteAccount,
          debit: mapping.isDebit ? amount : 0,
          credit: mapping.isDebit ? 0 : amount,
          memo: `${type} - ${payrollBatch.payPeriodStart} to ${payrollBatch.payPeriodEnd}`,
        });
      }
    }

    // Create credit entries for liabilities (taxes, deductions)
    for (const [type, amount] of Object.entries(aggregatedTotals.deductions)) {
      const mapping = this.findAccountMapping(type, 'deduction');
      if (mapping && amount > 0) {
        lines.push({
          account: mapping.netsuiteAccount,
          debit: mapping.isDebit ? amount : 0,
          credit: mapping.isDebit ? 0 : amount,
          memo: `${type} - ${payrollBatch.payPeriodStart} to ${payrollBatch.payPeriodEnd}`,
        });
      }
    }

    // Create tax liability entries
    for (const [type, amount] of Object.entries(aggregatedTotals.taxes)) {
      const mapping = this.findAccountMapping(type, 'tax');
      if (mapping && amount > 0) {
        lines.push({
          account: mapping.netsuiteAccount,
          debit: mapping.isDebit ? amount : 0,
          credit: mapping.isDebit ? 0 : amount,
          memo: `${type} - ${payrollBatch.payPeriodStart} to ${payrollBatch.payPeriodEnd}`,
        });
      }
    }

    // Create net pay liability entry
    if (payrollBatch.totalNetPay > 0) {
      lines.push({
        account: this.config.defaultAccounts.payrollLiability,
        debit: 0,
        credit: payrollBatch.totalNetPay,
        memo: `Net Pay Liability - ${payrollBatch.payPeriodStart} to ${payrollBatch.payPeriodEnd}`,
      });
    }

    return {
      tranId: `PAYROLL_${payrollBatch.batchId}`,
      tranDate: payrollBatch.payDate,
      memo: `Payroll Summary - ${payrollBatch.payPeriodStart} to ${payrollBatch.payPeriodEnd} (${payrollBatch.employeeCount} employees)`,
      lines,
    };
  }

  /**
   * Create detailed journal entries by department
   */
  private async createDepartmentJournalEntries(payrollBatch: WorkdayPayrollBatch): Promise<NetSuiteJournalEntry[]> {
    const journalEntries: NetSuiteJournalEntry[] = [];

    // Group payroll items by department
    const departmentGroups = this.groupPayrollItemsByDepartment(payrollBatch);

    for (const [department, items] of Object.entries(departmentGroups)) {
      const departmentMapping = this.findDepartmentMapping(department);
      const departmentTotals = this.aggregatePayrollTotals(items);

      const lines: NetSuiteJournalLine[] = [];

      // Create department-specific entries
      for (const [type, amount] of Object.entries(departmentTotals.earnings)) {
        const mapping = this.findAccountMapping(type, 'earning');
        if (mapping && amount > 0) {
          lines.push({
            account: mapping.netsuiteAccount,
            debit: mapping.isDebit ? amount : 0,
            credit: mapping.isDebit ? 0 : amount,
            department: departmentMapping?.netsuiteDepartment,
            class: departmentMapping?.netsuiteClass,
            location: departmentMapping?.netsuiteLocation,
            memo: `${type} - ${department}`,
          });
        }
      }

      if (lines.length > 0) {
        journalEntries.push({
          tranId: `PAYROLL_DEPT_${payrollBatch.batchId}_${department.replace(/\s+/g, '_').toUpperCase()}`,
          tranDate: payrollBatch.payDate,
          memo: `Payroll Detail - ${department} - ${payrollBatch.payPeriodStart} to ${payrollBatch.payPeriodEnd}`,
          lines,
        });
      }
    }

    return journalEntries;
  }

  /**
   * Aggregate payroll totals by type
   */
  private aggregatePayrollTotals(payrollItems: WorkdayPayrollItem[]): {
    earnings: Record<string, number>;
    deductions: Record<string, number>;
    taxes: Record<string, number>;
  } {
    const totals = {
      earnings: {} as Record<string, number>,
      deductions: {} as Record<string, number>,
      taxes: {} as Record<string, number>,
    };

    for (const item of payrollItems) {
      // Aggregate earnings
      for (const earning of item.earnings) {
        totals.earnings[earning.type] = (totals.earnings[earning.type] || 0) + earning.amount;
      }

      // Aggregate deductions
      for (const deduction of item.deductions) {
        totals.deductions[deduction.type] = (totals.deductions[deduction.type] || 0) + deduction.amount;
      }

      // Aggregate taxes
      for (const tax of item.taxes) {
        totals.taxes[tax.type] = (totals.taxes[tax.type] || 0) + tax.amount;
      }
    }

    return totals;
  }

  /**
   * Group payroll items by department
   */
  private groupPayrollItemsByDepartment(payrollBatch: WorkdayPayrollBatch): Record<string, WorkdayPayrollItem[]> {
    const groups: Record<string, WorkdayPayrollItem[]> = {};

    for (const item of payrollBatch.payrollItems) {
      const employee = payrollBatch.employees.find(emp => emp.employeeId === item.employeeId);
      const department = employee?.department || 'Unknown';

      if (!groups[department]) {
        groups[department] = [];
      }
      groups[department].push(item);
    }

    return groups;
  }

  /**
   * Find account mapping for a specific type
   */
  private findAccountMapping(workdayType: string, category: string): AccountMapping | undefined {
    return this.config.accountMappings.find(mapping => 
      mapping.workdayType.toLowerCase() === workdayType.toLowerCase() ||
      mapping.workdayType.toLowerCase().includes(workdayType.toLowerCase()) ||
      workdayType.toLowerCase().includes(mapping.workdayType.toLowerCase())
    );
  }

  /**
   * Find department mapping
   */
  private findDepartmentMapping(workdayDepartment: string): DepartmentMapping | undefined {
    return this.config.departmentMappings.find(mapping =>
      mapping.workdayDepartment.toLowerCase() === workdayDepartment.toLowerCase()
    );
  }

  /**
   * Validate journal entries before submission
   */
  validateJournalEntries(journalEntries: NetSuiteJournalEntry[]): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    for (const entry of journalEntries) {
      // Check if entry has lines
      if (!entry.lines || entry.lines.length === 0) {
        errors.push(`Journal entry ${entry.tranId} has no lines`);
        continue;
      }

      // Check if entry is balanced
      let totalDebits = 0;
      let totalCredits = 0;

      for (const line of entry.lines) {
        totalDebits += line.debit || 0;
        totalCredits += line.credit || 0;

        // Check if line has account
        if (!line.account) {
          errors.push(`Line in journal entry ${entry.tranId} is missing account`);
        }

        // Check if line has amount
        if ((line.debit || 0) === 0 && (line.credit || 0) === 0) {
          errors.push(`Line in journal entry ${entry.tranId} has no debit or credit amount`);
        }

        // Check if line has both debit and credit
        if ((line.debit || 0) > 0 && (line.credit || 0) > 0) {
          errors.push(`Line in journal entry ${entry.tranId} has both debit and credit amounts`);
        }
      }

      // Check if entry is balanced (within 1 cent tolerance)
      if (Math.abs(totalDebits - totalCredits) > 0.01) {
        errors.push(`Journal entry ${entry.tranId} is not balanced: Debits=${totalDebits}, Credits=${totalCredits}`);
      }
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Get mapping statistics for reporting
   */
  getMappingStatistics(payrollBatch: WorkdayPayrollBatch): {
    totalMappings: number;
    unmappedTypes: string[];
    mappedTypes: string[];
    departmentCoverage: number;
  } {
    const allTypes = new Set<string>();
    const mappedTypes = new Set<string>();
    const departments = new Set<string>();
    const mappedDepartments = new Set<string>();

    // Collect all types and departments
    for (const item of payrollBatch.payrollItems) {
      const employee = payrollBatch.employees.find(emp => emp.employeeId === item.employeeId);
      if (employee?.department) {
        departments.add(employee.department);
        if (this.findDepartmentMapping(employee.department)) {
          mappedDepartments.add(employee.department);
        }
      }

      // Collect earning types
      for (const earning of item.earnings) {
        allTypes.add(earning.type);
        if (this.findAccountMapping(earning.type, 'earning')) {
          mappedTypes.add(earning.type);
        }
      }

      // Collect deduction types
      for (const deduction of item.deductions) {
        allTypes.add(deduction.type);
        if (this.findAccountMapping(deduction.type, 'deduction')) {
          mappedTypes.add(deduction.type);
        }
      }

      // Collect tax types
      for (const tax of item.taxes) {
        allTypes.add(tax.type);
        if (this.findAccountMapping(tax.type, 'tax')) {
          mappedTypes.add(tax.type);
        }
      }
    }

    const unmappedTypes = Array.from(allTypes).filter(type => !mappedTypes.has(type));

    return {
      totalMappings: this.config.accountMappings.length,
      unmappedTypes,
      mappedTypes: Array.from(mappedTypes),
      departmentCoverage: departments.size > 0 ? (mappedDepartments.size / departments.size) * 100 : 0,
    };
  }
}