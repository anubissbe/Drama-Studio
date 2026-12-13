// Japanese Help Center articles: Not in the app yet.
export default {
  'coming-soon': {
    title: 'まだアプリにない機能',
    summary: 'よくある要望の正直な一覧と、それまでの対処法。',
    questions: ['ありますか', '機能はある', '足りない機能', '機能のリクエスト', '近日公開', 'ロードマップ'],
    keywords: ['ロードマップ', '予定', '要望', '今後の機能'],
    body: [
      { type: 'table', head: ['機能', '状況', 'それまでは'], rows: [
        ['縦長向けのスマートな自動リフレーム', '予定', '中央で切り抜き、位置を手で調整する'],
        ['文字起こしから言葉を消して編集', '予定', 'アシスタントに間を詰めるよう頼む'],
        ['手ぶれ補正、グリーンバック、物体の除去', '予定', 'マスクと Mask Generation'],
      ] },
      { type: 'p', text: 'アイデアや不具合は、GitHub のイシューに投稿してください。設定 › フィードバックを送信 からも報告できます。' },
      { type: 'action', action: 'openSettings:feedback', label: 'フィードバックの送り先' },
    ],
  },
}
