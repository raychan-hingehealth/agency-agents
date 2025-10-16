import axios, { AxiosInstance } from 'axios';
import * as crypto from 'crypto';
import { logger } from '../utils/logger';
import { 
  NetSuiteJournalEntry, 
  NetSuiteJournalLine, 
  NetSuiteApiResponse 
} from '../types/payroll';

export class NetSuiteClient {
  private client: AxiosInstance;
  private accountId: string;
  private consumerKey: string;
  private consumerSecret: string;
  private tokenId: string;
  private tokenSecret: string;

  constructor() {
    this.accountId = process.env.NETSUITE_ACCOUNT_ID!;
    this.consumerKey = process.env.NETSUITE_CONSUMER_KEY!;
    this.consumerSecret = process.env.NETSUITE_CONSUMER_SECRET!;
    this.tokenId = process.env.NETSUITE_TOKEN_ID!;
    this.tokenSecret = process.env.NETSUITE_TOKEN_SECRET!;

    this.client = axios.create({
      baseURL: process.env.NETSUITE_BASE_URL,
      timeout: 60000,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    });

    // Add request interceptor for OAuth 1.0 authentication
    this.client.interceptors.request.use(
      (config) => {
        const authHeader = this.generateOAuthHeader(config.method?.toUpperCase() || 'GET', config.url || '');
        config.headers.Authorization = authHeader;
        
        logger.debug('NetSuite API Request', {
          url: config.url,
          method: config.method,
        });
        
        return config;
      },
      (error) => {
        logger.error('NetSuite API Request Error', error);
        return Promise.reject(error);
      }
    );

    this.client.interceptors.response.use(
      (response) => {
        logger.debug('NetSuite API Response', {
          status: response.status,
          statusText: response.statusText,
        });
        return response;
      },
      (error) => {
        logger.error('NetSuite API Response Error', {
          status: error.response?.status,
          statusText: error.response?.statusText,
          data: error.response?.data,
        });
        return Promise.reject(error);
      }
    );
  }

  /**
   * Create a journal entry in NetSuite
   */
  async createJournalEntry(journalEntry: NetSuiteJournalEntry): Promise<NetSuiteApiResponse<string>> {
    try {
      // Validate journal entry
      this.validateJournalEntry(journalEntry);

      const payload = {
        tranDate: journalEntry.tranDate,
        postingPeriod: journalEntry.postingPeriod,
        subsidiary: journalEntry.subsidiary,
        currency: journalEntry.currency,
        memo: journalEntry.memo,
        tranId: journalEntry.tranId,
        line: journalEntry.lines.map((line, index) => ({
          linenum: index + 1,
          account: line.account,
          debit: line.debit || 0,
          credit: line.credit || 0,
          department: line.department,
          class: line.class,
          location: line.location,
          memo: line.memo,
          entity: line.entity,
        })),
      };

      const response = await this.client.post('/services/rest/record/v1/journalentry', payload);
      
      const internalId = response.data?.id || response.data?.internalId;
      
      logger.info('Created NetSuite journal entry', {
        internalId,
        tranId: journalEntry.tranId,
        totalLines: journalEntry.lines.length,
      });

      return {
        success: true,
        data: internalId,
        internalId,
      };
    } catch (error) {
      logger.error('Failed to create NetSuite journal entry', {
        error: error instanceof Error ? error.message : 'Unknown error',
        journalEntry,
      });
      
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Create multiple journal entries in batch
   */
  async createJournalEntriesBatch(journalEntries: NetSuiteJournalEntry[]): Promise<NetSuiteApiResponse<string[]>> {
    try {
      const results: string[] = [];
      const errors: string[] = [];

      // Process in smaller batches to avoid timeouts
      const batchSize = 10;
      for (let i = 0; i < journalEntries.length; i += batchSize) {
        const batch = journalEntries.slice(i, i + batchSize);
        
        const batchPromises = batch.map(async (entry) => {
          const result = await this.createJournalEntry(entry);
          if (result.success && result.data) {
            results.push(result.data);
          } else {
            errors.push(`Failed to create entry ${entry.tranId}: ${result.error}`);
          }
        });

        await Promise.all(batchPromises);
        
        // Add delay between batches to respect rate limits
        if (i + batchSize < journalEntries.length) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }

      logger.info('Completed NetSuite journal entries batch creation', {
        totalEntries: journalEntries.length,
        successful: results.length,
        failed: errors.length,
      });

      return {
        success: errors.length === 0,
        data: results,
        error: errors.length > 0 ? errors.join('; ') : undefined,
      };
    } catch (error) {
      logger.error('Failed to create NetSuite journal entries batch', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get account information by name or internal ID
   */
  async getAccount(identifier: string): Promise<NetSuiteApiResponse<any>> {
    try {
      const response = await this.client.get(`/services/rest/record/v1/account/${identifier}`);
      
      return {
        success: true,
        data: response.data,
      };
    } catch (error) {
      logger.error('Failed to get NetSuite account', { identifier, error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Search for accounts by criteria
   */
  async searchAccounts(criteria: { name?: string; type?: string }): Promise<NetSuiteApiResponse<any[]>> {
    try {
      const searchParams = new URLSearchParams();
      if (criteria.name) searchParams.append('name', criteria.name);
      if (criteria.type) searchParams.append('type', criteria.type);

      const response = await this.client.get(`/services/rest/query/v1/account?${searchParams.toString()}`);
      
      return {
        success: true,
        data: response.data?.items || [],
        totalCount: response.data?.totalResults,
      };
    } catch (error) {
      logger.error('Failed to search NetSuite accounts', { criteria, error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get employee record by ID
   */
  async getEmployee(employeeId: string): Promise<NetSuiteApiResponse<any>> {
    try {
      const response = await this.client.get(`/services/rest/record/v1/employee/${employeeId}`);
      
      return {
        success: true,
        data: response.data,
      };
    } catch (error) {
      logger.error('Failed to get NetSuite employee', { employeeId, error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get subsidiary information
   */
  async getSubsidiary(subsidiaryId: string): Promise<NetSuiteApiResponse<any>> {
    try {
      const response = await this.client.get(`/services/rest/record/v1/subsidiary/${subsidiaryId}`);
      
      return {
        success: true,
        data: response.data,
      };
    } catch (error) {
      logger.error('Failed to get NetSuite subsidiary', { subsidiaryId, error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get current accounting periods
   */
  async getAccountingPeriods(): Promise<NetSuiteApiResponse<any[]>> {
    try {
      const response = await this.client.get('/services/rest/query/v1/accountingperiod?q=closed IS false');
      
      return {
        success: true,
        data: response.data?.items || [],
      };
    } catch (error) {
      logger.error('Failed to get NetSuite accounting periods', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Validate journal entry before submission
   */
  private validateJournalEntry(journalEntry: NetSuiteJournalEntry): void {
    if (!journalEntry.lines || journalEntry.lines.length === 0) {
      throw new Error('Journal entry must have at least one line');
    }

    let totalDebits = 0;
    let totalCredits = 0;

    for (const line of journalEntry.lines) {
      if (!line.account) {
        throw new Error('Each journal entry line must have an account');
      }

      const debit = line.debit || 0;
      const credit = line.credit || 0;

      if (debit < 0 || credit < 0) {
        throw new Error('Debit and credit amounts must be positive');
      }

      if (debit > 0 && credit > 0) {
        throw new Error('A line cannot have both debit and credit amounts');
      }

      if (debit === 0 && credit === 0) {
        throw new Error('Each line must have either a debit or credit amount');
      }

      totalDebits += debit;
      totalCredits += credit;
    }

    if (Math.abs(totalDebits - totalCredits) > 0.01) {
      throw new Error(`Journal entry is not balanced: Debits=${totalDebits}, Credits=${totalCredits}`);
    }
  }

  /**
   * Generate OAuth 1.0 authorization header
   */
  private generateOAuthHeader(method: string, url: string): string {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = crypto.randomBytes(16).toString('hex');

    const parameters = {
      oauth_consumer_key: this.consumerKey,
      oauth_nonce: nonce,
      oauth_signature_method: 'HMAC-SHA256',
      oauth_timestamp: timestamp,
      oauth_token: this.tokenId,
      oauth_version: '1.0',
    };

    // Create parameter string
    const parameterString = Object.keys(parameters)
      .sort()
      .map(key => `${key}=${encodeURIComponent(parameters[key as keyof typeof parameters])}`)
      .join('&');

    // Create signature base string
    const signatureBaseString = [
      method.toUpperCase(),
      encodeURIComponent(url),
      encodeURIComponent(parameterString),
    ].join('&');

    // Create signing key
    const signingKey = [
      encodeURIComponent(this.consumerSecret),
      encodeURIComponent(this.tokenSecret),
    ].join('&');

    // Generate signature
    const signature = crypto
      .createHmac('sha256', signingKey)
      .update(signatureBaseString)
      .digest('base64');

    // Create authorization header
    const authParameters = {
      ...parameters,
      oauth_signature: signature,
    };

    const authHeader = 'OAuth ' + Object.keys(authParameters)
      .sort()
      .map(key => `${key}="${encodeURIComponent(authParameters[key as keyof typeof authParameters])}"`)
      .join(', ');

    return authHeader;
  }

  /**
   * Test connection to NetSuite
   */
  async testConnection(): Promise<boolean> {
    try {
      const response = await this.getAccountingPeriods();
      return response.success;
    } catch (error) {
      logger.error('NetSuite connection test failed', error);
      return false;
    }
  }
}