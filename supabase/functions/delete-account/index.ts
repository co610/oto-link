import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json({ error: "ログイン情報がありません。" }, 401);
    }

    const token = authHeader.replace("Bearer ", "");

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    if (!supabaseUrl || !anonKey || !serviceKey) {
      throw new Error("Supabaseの環境変数が不足しています。");
    }

    const authClient = createClient(supabaseUrl, anonKey);
    const { data: authData, error: authError } =
      await authClient.auth.getUser(token);

    if (authError || !authData.user) {
      return json({ error: "ログイン情報を確認できません。" }, 401);
    }

    const userId = authData.user.id;

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    // Storage内のユーザー専用ファイルを削除
    async function deleteStorageFolder(bucket: string) {
      const prefix = `${userId}/`;

      async function walk(path: string): Promise<void> {
        const { data, error } = await admin.storage
          .from(bucket)
          .list(path, { limit: 100 });

        if (error) throw error;

        const files: string[] = [];

        for (const item of data ?? []) {
          const itemPath = path ? `${path}/${item.name}` : item.name;

          if (item.id === null) {
            await walk(itemPath);
          } else {
            files.push(itemPath);
          }
        }

        if (files.length) {
          const { error: removeError } = await admin.storage
            .from(bucket)
            .remove(files);

          if (removeError) throw removeError;
        }
      }

      await walk(userId);
    }

    // 音声・動画ファイル
    await deleteStorageFolder("oto-activity-media");
    await deleteStorageFolder("oto-member-audio");

    // DM：送信・受信したものを削除
    const { error: dmError } = await admin
      .from("messages")
      .delete()
      .or(`sender_id.eq.${userId},receiver_id.eq.${userId}`);

    if (dmError) throw dmError;

    // グループチャット：自分の投稿だけ削除
    const { error: roomMessageError } = await admin
      .from("room_messages")
      .delete()
      .eq("sender_id", userId);

    if (roomMessageError) throw roomMessageError;

    // 自分の参加情報を削除
    const { error: memberError } = await admin
      .from("chat_room_members")
      .delete()
      .eq("user_id", userId);

    if (memberError) throw memberError;

    // 自分が作成した部屋の作成者情報だけ解除
    // 他のユーザーの部屋・メッセージは残す
    const { error: roomError } = await admin
      .from("chat_rooms")
      .update({ created_by: null })
      .eq("created_by", userId);

    if (roomError) throw roomError;

    // 活動・メンバー募集・ライブ告知などの投稿
    const { error: postError } = await admin
      .from("posts")
      .delete()
      .eq("user_id", userId);

    if (postError) throw postError;

    // プロフィール情報
    const { error: privateError } = await admin
      .from("profile_private")
      .delete()
      .eq("id", userId);

    if (privateError) throw privateError;

    const { error: profileError } = await admin
      .from("profiles")
      .delete()
      .eq("id", userId);

    if (profileError) throw profileError;

    // 最後にAuthアカウントを削除
    const { error: deleteUserError } =
      await admin.auth.admin.deleteUser(userId);

    if (deleteUserError) throw deleteUserError;

    return json({ success: true });
  } catch (error) {
    console.error("Account deletion error:", error);
    return json(
      { error: error instanceof Error ? error.message : "削除に失敗しました。" },
      500,
    );
  }
});