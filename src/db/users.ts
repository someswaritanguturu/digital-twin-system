import { db } from "./index.ts";
import { users, financialProfiles, transactions, predictions } from "./schema.ts";
import { eq } from "drizzle-orm";

export async function getOrCreateUser(uid: string, email: string, name: string) {
  try {
    const cleanEmail = email || `${uid}@demo-twin.com`;
    const cleanName = name || (cleanEmail.includes("@") ? cleanEmail.split("@")[0] : "User");

    // 1. Check if user already exists by userId
    let existingUser = (await db.select().from(users).where(eq(users.userId, uid)))[0];

    // 2. If not found by userId, check by email
    if (!existingUser && cleanEmail) {
      existingUser = (await db.select().from(users).where(eq(users.email, cleanEmail)))[0];
    }

    if (!existingUser) {
      try {
        const newUser = await db.insert(users)
          .values({
            userId: uid,
            name: cleanName,
            email: cleanEmail,
          })
          .returning();
        existingUser = newUser[0];
      } catch (insertErr) {
        // Race condition: another request created the user in the meantime
        existingUser = (await db.select().from(users).where(eq(users.userId, uid)))[0] ||
                       (await db.select().from(users).where(eq(users.email, cleanEmail)))[0];
      }
    }

    if (!existingUser) {
      throw new Error(`Unable to find or create user for UID ${uid}`);
    }

    const effectiveUserId = existingUser.userId;

    // 3. Ensure Financial Profile exists for effectiveUserId with zeroed initial state
    const existingProfile = (await db.select().from(financialProfiles).where(eq(financialProfiles.userId, effectiveUserId)))[0];
    if (!existingProfile) {
      try {
        await db.insert(financialProfiles).values({
          userId: effectiveUserId,
          income: 0,
          expense: 0,
          savings: 0,
          riskScore: 0,
        });
      } catch (profileErr) {
        // Profile may have been inserted concurrently
        console.warn("Notice: financial profile creation conflict handled:", profileErr);
      }
    }

    return existingUser;
  } catch (error) {
    console.error("Error in getOrCreateUser onboarding:", error);
    throw new Error("User onboarding failed. Please try again.", { cause: error });
  }
}

export async function resetUserData(userId: string) {
  try {
    // 1. Delete transactions
    await db.delete(transactions).where(eq(transactions.userId, userId));
    // 2. Delete predictions
    await db.delete(predictions).where(eq(predictions.userId, userId));
    // 3. Zero out financial profile
    await db.update(financialProfiles)
      .set({
        income: 0,
        expense: 0,
        savings: 0,
        riskScore: 0,
        updatedAt: new Date(),
      })
      .where(eq(financialProfiles.userId, userId));
    return { success: true };
  } catch (error) {
    console.error("Error in resetUserData:", error);
    throw error;
  }
}
