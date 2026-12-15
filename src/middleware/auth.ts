import { Request, Response, NextFunction } from "express";
import { adminAuth } from "../lib/firebase-admin.ts";
import { DecodedIdToken } from "firebase-admin/auth";

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized: Missing token" });
  }

  const token = authHeader.split("Bearer ")[1];

  // Intercept sandbox demo tokens for testing without real Firebase accounts
  if (token && token.startsWith("demo-sandbox-token-for-")) {
    const uid = token.replace("demo-sandbox-token-for-", "");
    req.user = {
      uid: uid,
      email: `${uid}@demo-twin.com`,
      name: "Dev Explorer",
      authTime: Math.floor(Date.now() / 1000),
      iss: "https://securetoken.google.com/demo-project",
      aud: "demo-project",
      sub: uid,
      exp: Math.floor(Date.now() / 1000) + 3600,
      firebase: {
        identities: {},
        sign_in_provider: "custom",
      },
    } as any;
    return next();
  }

  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = decodedToken;
    next();
  } catch (error) {
    console.error("Error verifying Firebase ID token:", error);
    return res.status(401).json({ error: "Unauthorized: Invalid token" });
  }
};
