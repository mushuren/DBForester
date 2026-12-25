import { Store, id, now } from "./store.js";
import {
  token,
  tokenHash,
  equal,
  passwordHash,
  passwordMatches,
  LoginLimiter,
} from "./security.js";
import { AppError } from "./errors.js";
import type { Member, MemberUpdateInput } from "../shared/contracts.js";
import type { Instance, Settings } from "./config.js";

export class Authentication {
  readonly limiter = new LoginLimiter();
  constructor(
    private store: Store,
    private instance: Instance,
    private settings: Settings,
  ) {}
  private issue(memberId: string) {
    const secret = token(),
      csrf = token();
    this.store.run(
      "INSERT INTO sessions VALUES (?,?,?,?)",
      tokenHash(secret),
      memberId,
      csrf,
      now() + this.settings.sessionSeconds,
    );
    return { secret, csrf_token: csrf, user: this.store.member(memberId)! };
  }
  async setup(username: string, password: string, setupToken: string) {
    if (!equal(setupToken, this.instance.bootstrapToken))
      throw new AppError(403, "SETUP_TOKEN", "初始化令牌不正确。");
    const hash = await passwordHash(password),
      name = username.trim();
    if (!name) throw new AppError(422, "USERNAME", "用户名不能为空。");
    const memberId = this.store.transaction(() => {
      if (this.store.initialized())
        throw new AppError(409, "ALREADY_INITIALIZED", "管理员已设置。");
      const memberId = id();
      this.store.run(
        "INSERT INTO members VALUES (?,?,?,?,?,?)",
        memberId,
        name,
        hash,
        1,
        0,
        now(),
      );
      return memberId;
    });
    return this.issue(memberId);
  }
  async login(username: string, password: string) {
    const row = this.store.get(
      "SELECT * FROM members WHERE username=?",
      username.trim(),
    );
    const valid = await passwordMatches(
      password,
      row?.password_hash ??
        "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    );
    if (!valid || !row || row.disabled)
      throw new AppError(401, "LOGIN_FAILED", "用户名或密码不正确。");
    return this.issue(row.id);
  }
  session(secret: string | undefined): { member: Member; csrf: string } {
    if (!secret) throw new AppError(401, "AUTH_REQUIRED", "请先登录。");
    const row = this.store.get(
        "SELECT user_id,csrf FROM sessions WHERE token_hash=? AND expires_at>?",
        tokenHash(secret),
        now(),
      ),
      member = row ? this.store.member(row.user_id) : undefined;
    if (!row || !member || member.disabled)
      throw new AppError(401, "SESSION_EXPIRED", "登录已失效，请重新登录。");
    return { member, csrf: row.csrf };
  }
  logout(secret: string) {
    this.store.run(
      "DELETE FROM sessions WHERE token_hash=?",
      tokenHash(secret),
    );
  }
  async add(username: string, password: string, isAdmin: boolean, disabled = false, beforeWrite?: () => void) {
    const name = username.trim();
    if (!name) throw new AppError(422, "USERNAME", "用户名不能为空。");
    const hash = await passwordHash(password),
      memberId = id();
    beforeWrite?.();
    this.store.run(
      "INSERT INTO members VALUES (?,?,?,?,?,?)",
      memberId,
      name,
      hash,
      Number(isAdmin),
      Number(disabled),
      now(),
    );
    return this.store.member(memberId)!;
  }
  async update(
    memberId: string,
    input: MemberUpdateInput,
    beforeWrite: (current: Member) => void,
  ) {
    const hash =
      input.password !== undefined
        ? await passwordHash(input.password)
        : undefined;
    return this.store.transaction(() => {
      const member = this.store.member(memberId);
      if (!member) throw new AppError(404, "MEMBER_NOT_FOUND", "成员不存在。");
      beforeWrite(member);
      if (
        member.is_admin &&
        !member.disabled &&
        (input.is_admin === false || input.disabled) &&
        this.store.get(
          "SELECT count(*) AS count FROM members WHERE is_admin=1 AND disabled=0",
        )!.count <= 1
      )
        throw new AppError(409, "LAST_ADMIN", "必须保留至少一个有效管理员。");
      this.store.run(
        "UPDATE members SET password_hash=COALESCE(?,password_hash),is_admin=COALESCE(?,is_admin),disabled=COALESCE(?,disabled) WHERE id=?",
        hash ?? null,
        input.is_admin === undefined ? null : Number(input.is_admin),
        input.disabled === undefined ? null : Number(input.disabled),
        memberId,
      );
      this.store.run("DELETE FROM sessions WHERE user_id=?", memberId);
      return this.store.member(memberId)!;
    });
  }
  reap() {
    this.store.run("DELETE FROM sessions WHERE expires_at<?", now());
    this.store.run(
      "DELETE FROM plans WHERE expires_at<? AND job_id IS NULL",
      now(),
    );
  }
}
