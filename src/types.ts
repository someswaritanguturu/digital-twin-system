export interface UserProfile {
  userId: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface Transaction {
  transactionId?: number;
  userId: string;
  amount: number;
  category: string;
  date: string;
  status: string;
  description: string;
  createdAt?: string;
}

export interface FinancialProfile {
  profileId: number;
  userId: string;
  income: number;
  expense: number;
  savings: number;
  riskScore: number;
  updatedAt: string;
}

export interface FutureForecast {
  month: string;
  predictedExpense: number;
  riskLevel: "low" | "medium" | "high";
  savingsTrend: "up" | "down" | "stable";
}

export interface TwinAlert {
  title: string;
  severity: "low" | "medium" | "high";
  details: string;
}

export interface DigitalTwinInsights {
  summary: string;
  forecasts: FutureForecast[];
  twinInsight: string;
  alerts: TwinAlert[];
}

export interface ReportData {
  reportId: string;
  timestamp: string;
  profile: FinancialProfile;
  categorySummary: {
    category: string;
    count: number;
    total: number;
  }[];
}
