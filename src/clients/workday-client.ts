import axios, { AxiosInstance } from 'axios';
import * as xml2js from 'xml2js';
import { format, subDays } from 'date-fns';
import { logger } from '../utils/logger';
import { 
  WorkdayEmployee, 
  WorkdayPayrollItem, 
  WorkdayPayrollBatch, 
  WorkdayApiResponse 
} from '../types/payroll';

export class WorkdayClient {
  private client: AxiosInstance;
  private tenantName: string;
  private username: string;
  private password: string;

  constructor() {
    this.tenantName = process.env.WORKDAY_TENANT_NAME!;
    this.username = process.env.WORKDAY_USERNAME!;
    this.password = process.env.WORKDAY_PASSWORD!;

    this.client = axios.create({
      baseURL: process.env.WORKDAY_BASE_URL,
      timeout: 30000,
      auth: {
        username: this.username,
        password: this.password,
      },
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        'SOAPAction': '',
      },
    });

    // Add request/response interceptors for logging
    this.client.interceptors.request.use(
      (config) => {
        logger.debug('Workday API Request', {
          url: config.url,
          method: config.method,
          headers: config.headers,
        });
        return config;
      },
      (error) => {
        logger.error('Workday API Request Error', error);
        return Promise.reject(error);
      }
    );

    this.client.interceptors.response.use(
      (response) => {
        logger.debug('Workday API Response', {
          status: response.status,
          statusText: response.statusText,
        });
        return response;
      },
      (error) => {
        logger.error('Workday API Response Error', {
          status: error.response?.status,
          statusText: error.response?.statusText,
          data: error.response?.data,
        });
        return Promise.reject(error);
      }
    );
  }

  /**
   * Get employees for payroll processing
   */
  async getEmployees(includeTerminated: boolean = false): Promise<WorkdayApiResponse<WorkdayEmployee[]>> {
    try {
      const soapEnvelope = this.buildGetWorkersSOAP(includeTerminated);
      
      const response = await this.client.post(
        `/ccx/service/${this.tenantName}/Human_Resources/v42.0`,
        soapEnvelope
      );

      const employees = await this.parseEmployeesResponse(response.data);
      
      logger.info(`Retrieved ${employees.length} employees from Workday`);
      
      return {
        success: true,
        data: employees,
        totalCount: employees.length,
      };
    } catch (error) {
      logger.error('Failed to get employees from Workday', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get payroll data for a specific pay period
   */
  async getPayrollData(
    payPeriodStart: Date,
    payPeriodEnd: Date
  ): Promise<WorkdayApiResponse<WorkdayPayrollBatch>> {
    try {
      const soapEnvelope = this.buildGetPayrollDataSOAP(payPeriodStart, payPeriodEnd);
      
      const response = await this.client.post(
        `/ccx/service/${this.tenantName}/Payroll/v42.0`,
        soapEnvelope
      );

      const payrollBatch = await this.parsePayrollDataResponse(response.data, payPeriodStart, payPeriodEnd);
      
      logger.info(`Retrieved payroll data for ${payrollBatch.employeeCount} employees`, {
        payPeriodStart: format(payPeriodStart, 'yyyy-MM-dd'),
        payPeriodEnd: format(payPeriodEnd, 'yyyy-MM-dd'),
        totalGrossPay: payrollBatch.totalGrossPay,
      });
      
      return {
        success: true,
        data: payrollBatch,
      };
    } catch (error) {
      logger.error('Failed to get payroll data from Workday', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get payroll data for the most recent completed pay period
   */
  async getLatestPayrollData(): Promise<WorkdayApiResponse<WorkdayPayrollBatch>> {
    // Assume bi-weekly pay periods ending on Fridays
    const today = new Date();
    const lastFriday = new Date(today);
    lastFriday.setDate(today.getDate() - ((today.getDay() + 2) % 7));
    
    const payPeriodEnd = lastFriday;
    const payPeriodStart = subDays(payPeriodEnd, 13); // 14-day pay period
    
    return this.getPayrollData(payPeriodStart, payPeriodEnd);
  }

  /**
   * Build SOAP envelope for getting workers
   */
  private buildGetWorkersSOAP(includeTerminated: boolean): string {
    const statusFilter = includeTerminated 
      ? '' 
      : '<wd:Worker_Status>Active</wd:Worker_Status>';

    return `<?xml version="1.0" encoding="UTF-8"?>
      <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wd="urn:com.workday/bsvc">
        <soapenv:Header/>
        <soapenv:Body>
          <wd:Get_Workers_Request wd:version="v42.0">
            <wd:Request_Criteria>
              <wd:Transaction_Log_Criteria_Data>
                <wd:Transaction_Date_Range_Data>
                  <wd:Updated_From>${format(subDays(new Date(), 30), 'yyyy-MM-dd')}</wd:Updated_From>
                  <wd:Updated_Through>${format(new Date(), 'yyyy-MM-dd')}</wd:Updated_Through>
                </wd:Transaction_Date_Range_Data>
              </wd:Transaction_Log_Criteria_Data>
              ${statusFilter}
            </wd:Request_Criteria>
            <wd:Response_Filter>
              <wd:Page>1</wd:Page>
              <wd:Count>999</wd:Count>
            </wd:Response_Filter>
            <wd:Response_Group>
              <wd:Include_Reference>true</wd:Include_Reference>
              <wd:Include_Personal_Information>true</wd:Include_Personal_Information>
              <wd:Include_Employment_Information>true</wd:Include_Employment_Information>
              <wd:Include_Compensation>true</wd:Include_Compensation>
              <wd:Include_Organizations>true</wd:Include_Organizations>
            </wd:Response_Group>
          </wd:Get_Workers_Request>
        </soapenv:Body>
      </soapenv:Envelope>`;
  }

  /**
   * Build SOAP envelope for getting payroll data
   */
  private buildGetPayrollDataSOAP(payPeriodStart: Date, payPeriodEnd: Date): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
      <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wd="urn:com.workday/bsvc">
        <soapenv:Header/>
        <soapenv:Body>
          <wd:Get_Payroll_Results_Request wd:version="v42.0">
            <wd:Request_Criteria>
              <wd:Pay_Period_Start_Date>${format(payPeriodStart, 'yyyy-MM-dd')}</wd:Pay_Period_Start_Date>
              <wd:Pay_Period_End_Date>${format(payPeriodEnd, 'yyyy-MM-dd')}</wd:Pay_Period_End_Date>
              <wd:Include_Payroll_Result_Details>true</wd:Include_Payroll_Result_Details>
            </wd:Request_Criteria>
            <wd:Response_Filter>
              <wd:Page>1</wd:Page>
              <wd:Count>999</wd:Count>
            </wd:Response_Filter>
            <wd:Response_Group>
              <wd:Include_Reference>true</wd:Include_Reference>
              <wd:Include_Payroll_Result_Data>true</wd:Include_Payroll_Result_Data>
              <wd:Include_Earnings>true</wd:Include_Earnings>
              <wd:Include_Deductions>true</wd:Include_Deductions>
              <wd:Include_Taxes>true</wd:Include_Taxes>
            </wd:Response_Group>
          </wd:Get_Payroll_Results_Request>
        </soapenv:Body>
      </soapenv:Envelope>`;
  }

  /**
   * Parse employees response from Workday SOAP XML
   */
  private async parseEmployeesResponse(xmlData: string): Promise<WorkdayEmployee[]> {
    const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false });
    const result = await parser.parseStringPromise(xmlData);
    
    const workers = result?.['soap:Envelope']?.['soap:Body']?.['wd:Get_Workers_Response']?.['wd:Response_Data']?.['wd:Worker'];
    
    if (!workers) {
      return [];
    }

    const workerArray = Array.isArray(workers) ? workers : [workers];
    
    return workerArray.map((worker: any) => {
      const workerData = worker['wd:Worker_Data'];
      const personalData = workerData?.['wd:Personal_Data'];
      const employmentData = workerData?.['wd:Employment_Data'];
      const organizationData = workerData?.['wd:Organization_Data'];

      return {
        employeeId: worker['wd:Worker_Reference']?.['wd:ID']?.[0]?._ || '',
        workerId: workerData?.['wd:Worker_ID'] || '',
        firstName: personalData?.['wd:Name_Data']?.['wd:Legal_Name_Data']?.['wd:Name_Detail_Data']?.['wd:First_Name'] || '',
        lastName: personalData?.['wd:Name_Data']?.['wd:Legal_Name_Data']?.['wd:Name_Detail_Data']?.['wd:Last_Name'] || '',
        email: personalData?.['wd:Contact_Data']?.['wd:Email_Address_Data']?.['wd:Email_Address'] || '',
        department: organizationData?.['wd:Worker_Organization_Data']?.[0]?.['wd:Organization_Data']?.['wd:Organization_Name'] || '',
        costCenter: organizationData?.['wd:Cost_Center_Reference']?.['wd:ID']?.[0]?._ || '',
        position: employmentData?.['wd:Worker_Job_Data']?.[0]?.['wd:Position_Data']?.['wd:Position_Title'] || '',
        hireDate: employmentData?.['wd:Worker_Status_Data']?.['wd:Hire_Date'] || '',
        terminationDate: employmentData?.['wd:Worker_Status_Data']?.['wd:Termination_Date'],
        status: employmentData?.['wd:Worker_Status_Data']?.['wd:Active'] === 'true' ? 'Active' as const : 'Terminated' as const,
      };
    });
  }

  /**
   * Parse payroll data response from Workday SOAP XML
   */
  private async parsePayrollDataResponse(
    xmlData: string, 
    payPeriodStart: Date, 
    payPeriodEnd: Date
  ): Promise<WorkdayPayrollBatch> {
    const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false });
    const result = await parser.parseStringPromise(xmlData);
    
    const payrollResults = result?.['soap:Envelope']?.['soap:Body']?.['wd:Get_Payroll_Results_Response']?.['wd:Response_Data']?.['wd:Payroll_Result'];
    
    if (!payrollResults) {
      throw new Error('No payroll results found in response');
    }

    const resultsArray = Array.isArray(payrollResults) ? payrollResults : [payrollResults];
    
    const employees: WorkdayEmployee[] = [];
    const payrollItems: WorkdayPayrollItem[] = [];
    let totalGrossPay = 0;
    let totalNetPay = 0;

    for (const result of resultsArray) {
      const workerRef = result['wd:Worker_Reference'];
      const payrollData = result['wd:Payroll_Result_Data'];
      
      const employeeId = workerRef?.['wd:ID']?.[0]?._ || '';
      const grossPay = parseFloat(payrollData?.['wd:Gross_Pay']?.['wd:Amount'] || '0');
      const netPay = parseFloat(payrollData?.['wd:Net_Pay']?.['wd:Amount'] || '0');
      
      totalGrossPay += grossPay;
      totalNetPay += netPay;

      // Extract earnings, deductions, and taxes
      const earnings = this.extractPayrollItems(payrollData?.['wd:Earnings']);
      const deductions = this.extractPayrollItems(payrollData?.['wd:Deductions']);
      const taxes = this.extractPayrollItems(payrollData?.['wd:Taxes']);

      payrollItems.push({
        employeeId,
        payPeriodStart: format(payPeriodStart, 'yyyy-MM-dd'),
        payPeriodEnd: format(payPeriodEnd, 'yyyy-MM-dd'),
        payDate: payrollData?.['wd:Pay_Date'] || format(new Date(), 'yyyy-MM-dd'),
        grossPay,
        netPay,
        regularHours: parseFloat(payrollData?.['wd:Regular_Hours'] || '0'),
        overtimeHours: parseFloat(payrollData?.['wd:Overtime_Hours'] || '0'),
        earnings,
        deductions,
        taxes,
      });
    }

    return {
      batchId: `WD_${format(payPeriodStart, 'yyyyMMdd')}_${format(payPeriodEnd, 'yyyyMMdd')}`,
      payPeriodStart: format(payPeriodStart, 'yyyy-MM-dd'),
      payPeriodEnd: format(payPeriodEnd, 'yyyy-MM-dd'),
      payDate: format(new Date(), 'yyyy-MM-dd'),
      employees,
      payrollItems,
      totalGrossPay,
      totalNetPay,
      employeeCount: payrollItems.length,
    };
  }

  /**
   * Extract payroll items (earnings, deductions, taxes) from XML data
   */
  private extractPayrollItems(itemsData: any): Array<{ type: string; amount: number; description?: string }> {
    if (!itemsData) return [];
    
    const items = Array.isArray(itemsData) ? itemsData : [itemsData];
    
    return items.map((item: any) => ({
      type: item?.['wd:Payroll_Item_Type']?.['wd:Payroll_Item_Type_Name'] || 'Unknown',
      amount: parseFloat(item?.['wd:Amount'] || '0'),
      description: item?.['wd:Description'],
    }));
  }

  /**
   * Test connection to Workday
   */
  async testConnection(): Promise<boolean> {
    try {
      const response = await this.getEmployees();
      return response.success;
    } catch (error) {
      logger.error('Workday connection test failed', error);
      return false;
    }
  }
}