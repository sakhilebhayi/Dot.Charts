<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** One instrument a person keeps on their charting watchlist. */
class WatchlistItem extends Model
{
    public const MAX_PER_ACCOUNT = 50;

    protected $fillable = ['user_id', 'symbol', 'asset_class'];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
