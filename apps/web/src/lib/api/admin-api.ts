/** 管理端 API 客户端封装 */

import { authFetch } from './client';

interface AdminUser {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  role: string;
  status: string;
  tokens: number;
  createdAt: string;
}

interface UsersListResponse {
  success: boolean;
  data?: {
    users: AdminUser[];
    meta: {
      total: number;
      page: number;
      limit: number;
      /** 可删除用户数：与列表同搜索条件 + 仅普通用户，界面承诺的删除量以此为准 */
      deletableCount: number;
      adminCount: number;
      disabledCount: number;
    };
  };
  error?: string;
}

interface UserResponse {
  success: boolean;
  data?: { user: AdminUser };
  error?: string;
  message?: string;
}

/** 批量删除的响应：deleted 为实际删除数，remaining 为因单次上限而未删的数量 */
interface BatchDeleteUsersResponse {
  success: boolean;
  data?: {
    deleted: number;
    remaining: number;
    mode: 'ids' | 'search';
  };
  error?: string;
  message?: string;
}

async function handleResponse<T>(res: Response): Promise<T> {
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `请求失败: ${res.status}`);
  }
  return data;
}

export const adminApi = {
  async listUsers(params?: { search?: string; page?: number; limit?: number }) {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set('search', params.search);
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.limit) searchParams.set('limit', String(params.limit));

    // 统一走 authFetch：401 时自动刷新 token 并重试，裸 fetch 会把管理端挡在会话过期之外
    const res = await authFetch(`/api/admin/users?${searchParams.toString()}`);
    return handleResponse<UsersListResponse>(res);
  },

  async createUser(data: { username: string; password: string; name?: string }) {
    const res = await authFetch('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return handleResponse<UserResponse>(res);
  },

  async updateUser(id: string, data: { name?: string; role?: string; status?: string; tokens?: number }) {
    const res = await authFetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return handleResponse<UserResponse>(res);
  },

  async deleteUser(id: string) {
    const res = await authFetch(`/api/admin/users/${id}`, {
      method: 'DELETE',
    });
    return handleResponse<{ success: boolean; message?: string }>(res);
  },

  /**
   * 批量删除用户（ADR-0079 决策 1）
   *
   * 两种互斥模式：
   * - `ids`：删除显式列出的用户；
   * - `search`：删除全部仍匹配该搜索词的普通用户。
   *
   * 服务端在超过单次上限时截断并回报 `remaining`，由调用方循环续删。
   */
  async batchDeleteUsers(params: { ids?: string[]; search?: string }) {
    const res = await authFetch('/api/admin/users', {
      method: 'DELETE',
      body: JSON.stringify(params),
    });
    return handleResponse<BatchDeleteUsersResponse>(res);
  },
};
