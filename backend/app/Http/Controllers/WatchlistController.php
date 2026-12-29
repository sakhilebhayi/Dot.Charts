<?php

namespace App\Http\Controllers;

use App\Models\WatchlistItem;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/** The signed-in person's own charting watchlist. Every query is scoped to their account. */
class WatchlistController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        return response()->json([
            'items' => WatchlistItem::where('user_id', $request->user('sanctum')->id)
                ->orderBy('id')
                ->get(['id', 'symbol', 'asset_class']),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'symbol' => ['required', 'string', MarketController::SYMBOL_RULE],
            'asset_class' => 'required|in:equity,crypto,commodity,forex',
        ]);

        $userId = $request->user('sanctum')->id;
        $symbol = strtoupper($validated['symbol']);

        return DB::transaction(function () use ($userId, $symbol, $validated): JsonResponse {
            // Two screens adding at the same moment take turns: changing the person's own row to what it is holds it, on SQLite and MariaDB alike.
            // Without it the list can pass its limit, and the same instrument added twice is an error page.
            DB::table('users')->where('id', $userId)->update(['id' => $userId]);

            $existing = WatchlistItem::where('user_id', $userId)
                ->where('asset_class', $validated['asset_class'])
                ->where('symbol', $symbol)
                ->first();
            if ($existing) {
                return response()->json($existing->only(['id', 'symbol', 'asset_class']));
            }

            if (WatchlistItem::where('user_id', $userId)->count() >= WatchlistItem::MAX_PER_ACCOUNT) {
                return response()->json([
                    'error' => 'Your watchlist is full ('.WatchlistItem::MAX_PER_ACCOUNT.' instruments). Remove one to add another.',
                ], 422);
            }

            $item = WatchlistItem::create([
                'user_id' => $userId,
                'symbol' => $symbol,
                'asset_class' => $validated['asset_class'],
            ]);

            return response()->json($item->only(['id', 'symbol', 'asset_class']), 201);
        }, 5);
    }

    public function destroy(Request $request, int $id): JsonResponse
    {
        WatchlistItem::where('id', $id)
            ->where('user_id', $request->user('sanctum')->id)
            ->firstOrFail()
            ->delete();

        return response()->json(['success' => true]);
    }
}
