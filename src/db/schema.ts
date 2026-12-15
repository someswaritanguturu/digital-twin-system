import { pgTable, text, integer, serial, timestamp, doublePrecision } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

// 1. Users table
// Matches: Users(User_ID, Name, Email, Password)
// We use the Firebase UID or a fallback unique string as User_ID.
export const users = pgTable("users", {
  userId: text("user_id").primaryKey(), // Primary Key (Firebase UID or fallback unique ID)
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  password: text("password"), // Nullable for Google Auth, populated for demo SQL auth
  createdAt: timestamp("created_at").defaultNow(),
});

// 2. Transactions table
// Matches: Transactions(Transaction_ID, User_ID, Amount, Category, Date)
// Added Status, Description, Name for richer UI presentation.
export const transactions = pgTable("transactions", {
  transactionId: serial("transaction_id").primaryKey(),
  userId: text("user_id")
    .references(() => users.userId, { onDelete: "cascade" })
    .notNull(),
  amount: doublePrecision("amount").notNull(),
  category: text("category").notNull(),
  date: text("date").notNull(), // Format: YYYY-MM-DD
  status: text("status").default("completed").notNull(), // 'completed', 'pending', 'failed'
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow(),
});

// 3. Financial_Profile table
// Matches: Financial_Profile(Profile_ID, User_ID, Income, Expense, Savings)
export const financialProfiles = pgTable("financial_profiles", {
  profileId: serial("profile_id").primaryKey(),
  userId: text("user_id")
    .references(() => users.userId, { onDelete: "cascade" })
    .notNull()
    .unique(),
  income: integer("income").default(0).notNull(),
  expense: integer("expense").default(0).notNull(),
  savings: integer("savings").default(0).notNull(),
  riskScore: integer("risk_score").default(35).notNull(), // 0 to 100 risk score
  updatedAt: timestamp("updated_at").defaultNow(),
});

// 4. Predictions table
// Matches: Predictions(Prediction_ID, User_ID, Future_Expense, Risk_Level)
export const predictions = pgTable("predictions", {
  predictionId: serial("prediction_id").primaryKey(),
  userId: text("user_id")
    .references(() => users.userId, { onDelete: "cascade" })
    .notNull(),
  futureExpense: integer("future_expense").notNull(),
  riskLevel: text("risk_level").notNull(), // 'low', 'medium', 'high'
  predictedMonth: text("predicted_month").notNull(), // e.g. "Jul 2026"
  savingsTrend: text("savings_trend").notNull(), // 'up', 'down', 'stable'
  aiInsight: text("ai_insight"), // Explanation text
  createdAt: timestamp("created_at").defaultNow(),
});

// Define relations for Drizzle queries
export const usersRelations = relations(users, ({ many, one }) => ({
  transactions: many(transactions),
  profile: one(financialProfiles, {
    fields: [users.userId],
    references: [financialProfiles.userId],
  }),
  predictions: many(predictions),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  user: one(users, {
    fields: [transactions.userId],
    references: [users.userId],
  }),
}));

export const financialProfilesRelations = relations(financialProfiles, ({ one }) => ({
  user: one(users, {
    fields: [financialProfiles.userId],
    references: [users.userId],
  }),
}));

export const predictionsRelations = relations(predictions, ({ one }) => ({
  user: one(users, {
    fields: [predictions.userId],
    references: [users.userId],
  }),
}));
