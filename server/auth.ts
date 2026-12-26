import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import type { Config } from "./config";
import type { Db } from "./db";
import { isObviousAbuse } from "./ai/moderation";
import { HttpError } from "./http";
import { userText } from "./security";

export interface User {
  id: string;
  email: string;
  name: string;
  role: "fan" | "admin";
}
declare global {
  namespace Express {
    interface Request { user?: User }
  }
}

const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${(await derive(password, salt, 64)).toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  return timingSafeEqual(await derive(password, salt, 64), Buffer.from(hash, "hex"));
}

const email = z.string().trim().toLowerCase().max(254).pipe(z.email("Enter a valid email address"));
// There is no role field: anything a client sends for it is dropped, and new accounts are always fans.
export const signupBody = z.object({
  email,
  password: z.string().min(6, "Use at least 6 characters for the password").max(200),
  name: userText.pipe(z.string().min(1, "Enter a name").max(40, "Keep the name under 40 characters")),
});
export const loginBody = z.object({ email, password: z.string().min(1, "Enter your password").max(200) });

export class Auth {
  // Compared against when the email is unknown, so response time does not reveal who has an account.
  private decoy = hashPassword(randomBytes(8).toString("hex"));

  constructor(private db: Db, private config: Config) {}

  private session(user: User) {
    const token = jwt.sign({}, this.config.jwtSecret, { subject: user.id, expiresIn: "14d", algorithm: "HS256" });
    return { token, user };
  }

  async signup(input: z.infer<typeof signupBody>) {
    // Names show up in chat and on the leaderboard, so they get the chat's word list.
    if (isObviousAbuse(input.name)) throw new HttpError(422, "blocked", "Choose a different name.");
    const [user] = await this.db.query<User>(
      `INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`,
      [input.email, await hashPassword(input.password), input.name],
    );
    if (!user) throw new HttpError(409, "email_taken", "An account with this email already exists. Log in instead.");
    return this.session(user);
  }

  async login(input: z.infer<typeof loginBody>) {
    const [row] = await this.db.query<User & { password_hash: string }>(
      "SELECT id, email, name, role, password_hash FROM users WHERE email = $1", [input.email],
    );
    const matches = await verifyPassword(input.password, row?.password_hash ?? (await this.decoy));
    if (!row || !matches) throw new HttpError(401, "bad_credentials", "Email or password is wrong.");
    const { password_hash: _, ...user } = row;
    return this.session(user);
  }

  async seed() {
    for (const u of this.config.seedUsers) {
      await this.db.query(
        `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash, role = excluded.role`,
        [u.email.toLowerCase(), await hashPassword(u.password), u.name, u.role],
      );
    }
  }

  /** Attaches the user when a valid token is sent. The role is read from the database, never from the token. */
  identify = async (req: Request, _res: Response, next: NextFunction) => {
    const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!token) return next();
    let id: string;
    try {
      id = jwt.verify(token, this.config.jwtSecret, { algorithms: ["HS256"] }).sub as string;
    } catch {
      throw new HttpError(401, "bad_token", "Your session has expired. Log in again.");
    }
    const [user] = await this.db.query<User>("SELECT id, email, name, role FROM users WHERE id = $1", [id]);
    if (!user) throw new HttpError(401, "bad_token", "Your session has expired. Log in again.");
    req.user = user;
    next();
  };

  requireUser = (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw new HttpError(401, "login_required", "Log in to do this.");
    next();
  };

  requireAdmin = (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw new HttpError(401, "login_required", "Log in to do this.");
    if (req.user.role !== "admin") throw new HttpError(403, "admin_only", "Only an admin can do this.");
    next();
  };
}
