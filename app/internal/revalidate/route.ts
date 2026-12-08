import { revalidatePath, revalidateTag } from "next/cache";
import { handleRevalidateMenu } from "@/lib/menu-data";

export async function POST(request: Request): Promise<Response> {
  return handleRevalidateMenu(
    request,
    revalidateTag,
    process.env.REVALIDATE_SECRET,
    revalidatePath,
  );
}
