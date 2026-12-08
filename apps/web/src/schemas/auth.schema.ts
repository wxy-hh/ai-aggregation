import { z } from 'zod';

export const USERNAME_REGEX = /^[a-z0-9_]+$/;

/**
 * 管理端单次批量删除的用户数上限（ADR-0079 决策 1）
 *
 * 取值沿用 ADR-0076 的量级先例（单次删除数量上限 100），但**非等量等价**：
 * ADR-0076 删的是会话（轻量行、无深度级联），此处删的是用户——`User` 有 28 个
 * 模型以 `onDelete: Cascade` 级联到它，100 个用户意味着单个事务内约 2800 次级联操作。
 * 该上限是**初始取值**，其事务时长与持锁时长未实测，须以实测耗时复核。
 */
export const ADMIN_BATCH_DELETE_MAX_IDS = 100;

/** 选填字段的空值归一化：空字符串（含纯空白）视为未填写 */
function optionalField<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema.optional()
  );
}

/** 邮箱（统一小写存储与比对） */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('邮箱格式不正确')
  .max(254, '邮箱长度超出限制');

/** 6 位数字验证码 */
export const emailCodeSchema = z.string().trim().regex(/^\d{6}$/, '验证码为 6 位数字');

/** 注册请求；邮箱选填，填写则必须带邮箱验证码 */
export const registerSchema = z
  .object({
    username: z
      .string()
      .trim()
      .toLowerCase()
      .min(3, '用户名至少 3 个字符')
      .max(30, '用户名最多 30 个字符')
      .regex(USERNAME_REGEX, '用户名只能包含英文字母、数字和下划线'),
    password: z.string().min(8, '密码至少 8 位字符'),
    name: z.string().trim().optional(),
    email: optionalField(emailSchema),
    emailCode: optionalField(emailCodeSchema),
  })
  .superRefine((data, ctx) => {
    if (data.email && !data.emailCode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['emailCode'],
        message: '请填写邮箱验证码',
      });
    }
  });

/** 发送邮箱验证码请求（忘记密码不发验证码，走重置链接） */
export const sendEmailCodeSchema = z.object({
  purpose: z.enum(['register', 'bind'], { message: '验证码用途不合法' }),
  email: emailSchema,
});

/** 绑定/更换邮箱请求 */
export const bindEmailSchema = z.object({
  email: emailSchema,
  code: emailCodeSchema,
});

/** 登录请求 */
export const loginSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, '请输入用户名'),
  password: z.string().min(1, '请输入密码'),
});

/**
 * 忘记密码请求：支持用户名或邮箱（按是否含 @ 区分）。
 * `username` 为旧客户端字段，保留兼容。
 */
export const forgotPasswordSchema = z
  .object({
    account: z.string().trim().toLowerCase().min(1, '请输入用户名或邮箱').optional(),
    username: z.string().trim().toLowerCase().min(1, '请输入用户名或邮箱').optional(),
  })
  .refine((data) => Boolean(data.account || data.username), {
    message: '请输入用户名或邮箱',
    path: ['account'],
  });

/** 重置密码请求 */
export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Token 不能为空'),
  newPassword: z.string().min(8, '密码至少 8 位字符'),
});

/** 更新个人资料请求 */
export const updateProfileSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, '用户名至少 3 个字符')
    .max(30, '用户名最多 30 个字符')
    .regex(USERNAME_REGEX, '用户名只能包含英文字母、数字和下划线')
    .optional(),
  name: z.string().trim().max(50, '昵称最多 50 个字符').optional(),
  avatar: z.string().url('头像 URL 格式不正确').optional(),
  memorySearchEnabled: z.boolean().optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type SendEmailCodeInput = z.infer<typeof sendEmailCodeSchema>;
export type BindEmailInput = z.infer<typeof bindEmailSchema>;

/** 超管创建用户 */
export const adminCreateUserSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, '用户名至少 3 个字符')
    .max(30, '用户名最多 30 个字符')
    .regex(USERNAME_REGEX, '用户名只能包含英文字母、数字和下划线'),
  password: z.string().min(8, '密码至少 8 位字符'),
  name: z.string().trim().max(50, '昵称最多 50 个字符').optional(),
});

/** 超管更新用户 */
export const adminUpdateUserSchema = z.object({
  name: z.string().trim().max(50, '昵称最多 50 个字符').optional(),
  role: z.enum(['user', 'admin']).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  tokens: z.number().int().min(0, 'Token 额度不能为负数').optional(),
});

/** 管理端用户列表查询参数 */
export const adminUsersQuerySchema = z.object({
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

/**
 * 管理端批量删除用户请求体（ADR-0079 决策 1）
 *
 * 两种互斥模式：
 * - `ids`：删除显式列出的用户；
 * - `search`：删除全部仍匹配该搜索词的普通用户。
 *
 * 两者不得同时提供——并集语义会让「删了哪些」变得不可预期。
 *
 * 长度上限说明：`adminUsersQuerySchema` 的 `search` 无长度上限，而批量删除的
 * 搜索词会进入 `contains` 查询，无上限字符串是实打实的校验缺口，故此处独立定义。
 */
export const adminBatchDeleteUsersSchema = z
  .object({
    ids: z
      .array(z.string().min(1))
      .min(1, '请至少选择一个用户')
      .max(ADMIN_BATCH_DELETE_MAX_IDS, `单次最多删除 ${ADMIN_BATCH_DELETE_MAX_IDS} 个用户`)
      .optional(),
    search: z.string().trim().min(1).max(100, '搜索关键词不能超过 100 个字符').optional(),
  })
  .strict()
  .refine((data) => Boolean(data.ids) !== Boolean(data.search), {
    message: '请选择要删除的用户，或使用搜索条件批量删除（二者只能选其一）',
  });

export type AdminCreateUserInput = z.infer<typeof adminCreateUserSchema>;
export type AdminUpdateUserInput = z.infer<typeof adminUpdateUserSchema>;
export type AdminUsersQuery = z.infer<typeof adminUsersQuerySchema>;
export type AdminBatchDeleteUsersInput = z.infer<typeof adminBatchDeleteUsersSchema>;
