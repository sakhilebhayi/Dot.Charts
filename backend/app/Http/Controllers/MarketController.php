<?php

namespace App\Http\Controllers;

use App\Services\AnalyticsServiceClient;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use RuntimeException;

/**
 * Market data for the charting page. The browser only ever talks to this application: the price service fetches the
 * bars (Binance for crypto, Yahoo Finance for the rest) and says how fresh they are.
 */
class MarketController extends Controller
{
    public const SYMBOL_RULE = 'regex:/^[A-Za-z0-9^=.\-\/]{1,20}$/';

    public function __construct(private readonly AnalyticsServiceClient $analyticsClient) {}

    public function candles(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'symbol' => ['required', 'string', self::SYMBOL_RULE],
            'asset_class' => 'nullable|in:equity,crypto,commodity,forex',
            'interval' => 'nullable|in:1m,5m,15m,1h,4h,1d,1w',
            'limit' => 'nullable|integer|min:1|max:1000',
        ]);

        try {
            $result = $this->analyticsClient->candles(
                $validated['symbol'],
                $validated['asset_class'] ?? 'equity',
                $validated['interval'] ?? '1d',
                (int) ($validated['limit'] ?? 500),
            );
        } catch (RuntimeException $e) {
            // The client does not keep the upstream status apart (see OptionsVolController): one code for every failure.
            return response()->json(['success' => false, 'error' => $e->getMessage()], 503);
        }

        return response()->json(['success' => true, 'result' => $result]);
    }
}
