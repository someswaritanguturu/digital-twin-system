import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import * as dotenv from "dotenv";
import { db } from "./src/db/index.ts";
import { users, transactions, financialProfiles, predictions } from "./src/db/schema.ts";
import { eq, desc, and, like, sql } from "drizzle-orm";
import { requireAuth, AuthRequest } from "./src/middleware/auth.ts";
import { getOrCreateUser, resetUserData } from "./src/db/users.ts";
import { GoogleGenAI } from "@google/genai";

// Load environment variables
dotenv.config();

// Port and Host Configuration
const PORT = 3000;
const HOST = "0.0.0.0";

// Lazy Gemini SDK client initialization
let aiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  if (!aiClient) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      throw new Error("GEMINI_API_KEY environment variable is not configured. Please add it to your secrets panel.");
    }
    aiClient = new GoogleGenAI({ apiKey: key });
  }
  return aiClient;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // ==========================================
  // PUBLIC ENDPOINTS
  // ==========================================
  
  // Health check
  app.get("/api/health", (req, res) => {
    res.json({ status: "healthy", timestamp: new Date().toISOString() });
  });

  // ==========================================
  // AUTHENTICATED ENDPOINTS (Firebase Securing)
  // ==========================================

  // 1. Synchronize / Register Firebase Authenticated User in PostgreSQL DB
  app.post("/api/auth/sync", requireAuth, async (req: AuthRequest, res) => {
    try {
      const firebaseUser = req.user;
      if (!firebaseUser) {
        return res.status(401).json({ error: "Unauthorized: Invalid token verification" });
      }

      const { email, name, uid } = firebaseUser;
      
      // Upsert user in Cloud SQL PostgreSQL
      const dbUser = await getOrCreateUser(uid, email || `${uid}@demo-twin.com`, name || "Anonymous User");
      
      res.json({
        success: true,
        message: "User synchronized successfully in SQL Shadow Profile Database.",
        user: dbUser,
      });
    } catch (error: any) {
      console.error("Auth Sync Error:", error);
      res.status(500).json({ error: error.message || "Authentication sync failure" });
    }
  });

  // 2. Main Dashboard Stats and Overview data
  app.get("/api/dashboard", requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) return res.status(401).json({ error: "Unauthorized" });

      const email = req.user?.email || `${uid}@demo-twin.com`;
      const name = req.user?.name || (email.includes("@") ? email.split("@")[0] : "User");

      // Ensure user and initial financial profile exist safely in DB
      await getOrCreateUser(uid, email, name);

      // Fetch Profile
      const profileResult = await db.select().from(financialProfiles).where(eq(financialProfiles.userId, uid));
      const profile = profileResult[0];

      // Fetch Recent Transactions
      const recentTx = await db.select()
        .from(transactions)
        .where(eq(transactions.userId, uid))
        .orderBy(desc(transactions.date))
        .limit(10);

      // Fetch Predictions
      const userPreds = await db.select()
        .from(predictions)
        .where(eq(predictions.userId, uid))
        .orderBy(desc(predictions.createdAt))
        .limit(3);

      res.json({
        profile,
        recentTransactions: recentTx,
        predictions: userPreds,
      });
    } catch (error: any) {
      console.error("Dashboard Fetch Error:", error);
      res.status(500).json({ error: error.message || "Database fetch failure" });
    }
  });

  // 3. Transactions Module Endpoints
  // GET: Fetch user transactions with filters, sorting, search
  app.get("/api/transactions", requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) return res.status(401).json({ error: "Unauthorized" });

      const email = req.user?.email || `${uid}@demo-twin.com`;
      const name = req.user?.name || (email.includes("@") ? email.split("@")[0] : "User");
      await getOrCreateUser(uid, email, name);

      const { search, category, sort, status } = req.query;

      // Base query condition
      let conditions = [eq(transactions.userId, uid)];

      if (category && category !== "All") {
        conditions.push(eq(transactions.category, category as string));
      }

      if (status && status !== "All") {
        conditions.push(eq(transactions.status, status as string));
      }

      if (search) {
        conditions.push(like(transactions.description, `%${search}%`));
      }

      let orderByClause;
      if (sort === "date_asc") {
        orderByClause = [transactions.date];
      } else if (sort === "amount_desc") {
        orderByClause = [desc(sql`ABS(${transactions.amount})`)];
      } else if (sort === "amount_asc") {
        orderByClause = [sql`ABS(${transactions.amount})` as any];
      } else {
        // default: date_desc
        orderByClause = [desc(transactions.date)];
      }

      const results = await db.select()
        .from(transactions)
        .where(and(...conditions))
        .orderBy(...orderByClause);
      res.json(results);
    } catch (error: any) {
      console.error("Transactions Query Error:", error);
      res.status(500).json({ error: error.message || "Database query failure" });
    }
  });

  // POST: Add new transaction and update Digital Twin profile stats
  app.post("/api/transactions", requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) return res.status(401).json({ error: "Unauthorized" });

      const email = req.user?.email || `${uid}@demo-twin.com`;
      const name = req.user?.name || (email.includes("@") ? email.split("@")[0] : "User");
      await getOrCreateUser(uid, email, name);

      const { amount, category, date, description, status } = req.body;

      if (!amount || !category || !date) {
        return res.status(400).json({ error: "Missing required transaction fields: amount, category, date" });
      }

      // 1. Insert new transaction in Cloud SQL
      const insertedTx = await db.insert(transactions).values({
        userId: uid,
        amount: parseFloat(amount),
        category,
        date,
        description: description || `Manual ${category} entry`,
        status: status || "completed",
      }).returning();

      // 2. Fetch all transactions to re-calculate stats & live predictive scoring
      const allTx = await db.select().from(transactions).where(eq(transactions.userId, uid));
      
      let totalIncome = 0;
      let totalExpense = 0;

      allTx.forEach(tx => {
        if (tx.status === "completed") {
          if (tx.amount > 0) {
            totalIncome += tx.amount;
          } else {
            totalExpense += Math.abs(tx.amount);
          }
        }
      });

      const totalSavings = totalIncome - totalExpense;

      // Calculate automated risk score (demo model logic based on expense-to-income ratio)
      const ratio = totalIncome > 0 ? (totalExpense / totalIncome) * 100 : 100;
      let calculatedRisk = Math.min(100, Math.max(10, Math.round(ratio * 0.75)));
      
      // If transport or entertainment exceeds 30% of expense, increase risk
      const categoryTotals: Record<string, number> = {};
      allTx.forEach(tx => {
        if (tx.amount < 0) {
          const cat = tx.category.toLowerCase();
          categoryTotals[cat] = (categoryTotals[cat] || 0) + Math.abs(tx.amount);
        }
      });

      const entertainmentExp = categoryTotals["entertainment"] || 0;
      if (totalExpense > 0 && (entertainmentExp / totalExpense) > 0.25) {
        calculatedRisk = Math.min(95, calculatedRisk + 12);
      }

      // 3. Update Financial Profile
      const updatedProfile = await db.update(financialProfiles)
        .set({
          income: Math.round(totalIncome),
          expense: Math.round(totalExpense),
          savings: Math.round(totalSavings),
          riskScore: calculatedRisk,
          updatedAt: new Date(),
        })
        .where(eq(financialProfiles.userId, uid))
        .returning();

      res.json({
        success: true,
        transaction: insertedTx[0],
        profile: updatedProfile[0],
      });
    } catch (error: any) {
      console.error("Add Transaction Error:", error);
      res.status(500).json({ error: error.message || "Failed to process transaction" });
    }
  });

  // PUT & POST: Direct Profile Configuration (Income / Expense / Target budget)
  const handleProfileUpdate = async (req: AuthRequest, res: any) => {
    try {
      const uid = req.user?.uid;
      if (!uid) return res.status(401).json({ error: "Unauthorized" });

      const email = req.user?.email || `${uid}@demo-twin.com`;
      const name = req.user?.name || (email.includes("@") ? email.split("@")[0] : "User");
      await getOrCreateUser(uid, email, name);

      const { income, expense, savings, riskScore } = req.body;
      const parsedIncome = Number(income) || 0;
      const parsedExpense = Number(expense) || 0;
      const parsedSavings = savings !== undefined ? Number(savings) : (parsedIncome - parsedExpense);
      const parsedRisk = riskScore !== undefined ? Number(riskScore) : (parsedIncome > 0 ? Math.min(100, Math.round((parsedExpense / parsedIncome) * 75)) : 0);

      const updated = await db.update(financialProfiles)
        .set({
          income: parsedIncome,
          expense: parsedExpense,
          savings: parsedSavings,
          riskScore: parsedRisk,
          updatedAt: new Date(),
        })
        .where(eq(financialProfiles.userId, uid))
        .returning();

      let profile = updated[0];
      if (!profile) {
        const inserted = await db.insert(financialProfiles).values({
          userId: uid,
          income: parsedIncome,
          expense: parsedExpense,
          savings: parsedSavings,
          riskScore: parsedRisk,
        }).returning();
        profile = inserted[0];
      }

      res.json({ success: true, profile });
    } catch (error: any) {
      console.error("Profile Update Error:", error);
      res.status(500).json({ error: error.message || "Failed to update profile" });
    }
  };

  app.put("/api/profile", requireAuth, handleProfileUpdate);
  app.post("/api/profile", requireAuth, handleProfileUpdate);

  // POST: Zero / Reset All User Data
  app.post("/api/reset", requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) return res.status(401).json({ error: "Unauthorized" });

      const email = req.user?.email || `${uid}@demo-twin.com`;
      const name = req.user?.name || (email.includes("@") ? email.split("@")[0] : "User");
      await getOrCreateUser(uid, email, name);

      await resetUserData(uid);

      res.json({
        success: true,
        message: "All data and features have been zeroed successfully.",
        profile: {
          userId: uid,
          income: 0,
          expense: 0,
          savings: 0,
          riskScore: 0,
        },
      });
    } catch (error: any) {
      console.error("Reset Data Error:", error);
      res.status(500).json({ error: error.message || "Failed to reset data" });
    }
  });

  // 4. AI Gemini Twin Financial Simulation & Insights
  app.post("/api/digital-twin/predict", requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) return res.status(401).json({ error: "Unauthorized" });

      const email = req.user?.email || `${uid}@demo-twin.com`;
      const name = req.user?.name || (email.includes("@") ? email.split("@")[0] : "User");
      await getOrCreateUser(uid, email, name);

      // Fetch latest profile and recent transactions
      const profileResult = await db.select().from(financialProfiles).where(eq(financialProfiles.userId, uid));
      const profile = profileResult[0] || { income: 0, expense: 0, savings: 0, riskScore: 0 };

      const txList = await db.select()
        .from(transactions)
        .where(eq(transactions.userId, uid))
        .orderBy(desc(transactions.date))
        .limit(10);

      // If user has zero data, return pristine zero baseline response
      if (profile.income === 0 && profile.expense === 0 && txList.length === 0) {
        const zeroResult = {
          summary: "Digital twin initialized in zero baseline state. Ready for personal telemetry stream. Add your income and transactions to project simulated future spending in INR.",
          forecasts: [
            { month: "Month 1", predictedExpense: 0, riskLevel: "low", savingsTrend: "stable" },
            { month: "Month 2", predictedExpense: 0, riskLevel: "low", savingsTrend: "stable" },
            { month: "Month 3", predictedExpense: 0, riskLevel: "low", savingsTrend: "stable" }
          ],
          twinInsight: "Awaiting your first transactions to synthesize your personal financial behavior and spending trajectory.",
          alerts: [
            { title: "Zero Baseline Initialized", severity: "low", details: "All feature metrics are zeroed. Add personal income and expense records to activate live risk telemetry." }
          ]
        };
        return res.json(zeroResult);
      }

      const promptMsg = `
        You are the advanced Digital Twin Financial Predictor Core. All figures are in Indian Rupees (INR, ₹).
        Analyze this user's live profile and recent activities to simulate the next 3 months of shadow activities and predict future spending in Indian Rupees (₹).
        
        Profile stats:
        - Monthly Income: ₹${profile.income}
        - Monthly Expenses: ₹${profile.expense}
        - Current Savings: ₹${profile.savings}
        - Current Risk Score: ${profile.riskScore}/100
        
        Recent transaction list (amount is positive for income, negative for expenses):
        ${txList.length > 0 ? txList.map(tx => `- ${tx.date}: ₹${tx.amount} [${tx.category}] - ${tx.description}`).join("\n") : "No individual transaction records logged yet."}
        
        Generate a comprehensive, professional AI analysis report in Indian Rupees based on their actual financial numbers.
        It must contain a brief JSON block with exact future prediction estimates for the next 3 months (expenses, trend, risk level), plus customized, actionable recommendations for the user.
        
        Format your entire output as a JSON object with this EXACT structure:
        {
          "summary": "A high-level synthesis of their digital financial twin state using rupee sign ₹ (2-3 sentences)",
          "forecasts": [
            { "month": "Month 1", "predictedExpense": ${profile.expense || 0}, "riskLevel": "${profile.riskScore > 60 ? 'high' : 'low'}", "savingsTrend": "stable" },
            { "month": "Month 2", "predictedExpense": ${profile.expense || 0}, "riskLevel": "low", "savingsTrend": "stable" },
            { "month": "Month 3", "predictedExpense": ${profile.expense || 0}, "riskLevel": "low", "savingsTrend": "stable" }
          ],
          "twinInsight": "A highly styled, precise description of their financial twin's future behavioral trends in INR.",
          "alerts": [
            { "title": "Telemetry Update", "severity": "low", "details": "Summary of active discretionary trajectory." }
          ]
        }
        
        Ensure you only return valid parseable JSON. Do not write any markdown code fences around it.
      `;

      let aiResult;
      try {
        const aiInstance = getGeminiClient();
        const response = await aiInstance.models.generateContent({
          model: "gemini-3.5-flash",
          contents: promptMsg,
        });

        const rawText = response.text || "{}";
        const cleanedText = rawText.replace(/```json/g, "").replace(/```/g, "").trim();
        aiResult = JSON.parse(cleanedText);
      } catch (geminiError: any) {
        console.warn("Gemini API fallback:", geminiError);
        
        const baseFutureExpense = Math.round((profile.expense || 0) * 1.02);
        const riskLevelStr = profile.riskScore > 60 ? "high" : (profile.riskScore > 35 ? "medium" : "low");
        
        aiResult = {
          summary: `Personal financial twin profile evaluated. Base monthly income is ₹${profile.income.toLocaleString()} with current expense profile at ₹${profile.expense.toLocaleString()}.`,
          forecasts: [
            { month: "Month 1", predictedExpense: baseFutureExpense, riskLevel: riskLevelStr, savingsTrend: "stable" },
            { month: "Month 2", predictedExpense: Math.round(baseFutureExpense * 1.03), riskLevel: riskLevelStr, savingsTrend: "stable" },
            { month: "Month 3", predictedExpense: Math.round(baseFutureExpense * 0.98), riskLevel: "low", savingsTrend: "up" }
          ],
          twinInsight: "Digital twin is tracking your personal transactions. Inject additional expense entries to generate sharper predictive precision.",
          alerts: [
            { title: "Twin Telemetry Active", severity: "low", details: "All calculations are running live against your personal database records." }
          ]
        };
      }

      // Save predictions to DB
      if (aiResult.forecasts && Array.isArray(aiResult.forecasts)) {
        for (const fc of aiResult.forecasts) {
          await db.insert(predictions).values({
            userId: uid,
            futureExpense: fc.predictedExpense || 0,
            riskLevel: fc.riskLevel || "low",
            predictedMonth: fc.month || "Month 1",
            savingsTrend: fc.savingsTrend || "stable",
            aiInsight: aiResult.twinInsight || "",
          });
        }
      }

      res.json(aiResult);
    } catch (error: any) {
      console.error("AI Prediction Error:", error);
      res.status(500).json({ error: error.message || "Failed to trigger AI predictor model" });
    }
  });

  // 5. PDF/SQL generated Reports endpoint
  app.get("/api/reports/summary", requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) return res.status(401).json({ error: "Unauthorized" });

      const email = req.user?.email || `${uid}@demo-twin.com`;
      const name = req.user?.name || (email.includes("@") ? email.split("@")[0] : "User");
      await getOrCreateUser(uid, email, name);

      // Fetch totals & category summaries using raw-style Drizzle aggregations
      const categorySummary = await db.select({
        category: transactions.category,
        count: sql<number>`count(*)::int`,
        total: sql<number>`sum(${transactions.amount})::double precision`
      })
      .from(transactions)
      .where(eq(transactions.userId, uid))
      .groupBy(transactions.category);

      const profileResult = await db.select().from(financialProfiles).where(eq(financialProfiles.userId, uid));
      const profile = profileResult[0];

      res.json({
        categorySummary,
        profile,
        timestamp: new Date().toLocaleDateString(),
        reportId: `DTS-RPT-${Math.floor(Math.random() * 900000 + 100000)}`,
      });
    } catch (error: any) {
      console.error("Report generation error:", error);
      res.status(500).json({ error: error.message || "Failed to compile financial summaries" });
    }
  });

  // ==========================================
  // STATIC ASSETS & VITE INTEGRATION
  // ==========================================

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`[VIRTUAL SHADOW] server running successfully at http://${HOST}:${PORT}`);
  });
}

startServer().catch(err => {
  console.error("Fatal Server Bootstrap Failure:", err);
});
