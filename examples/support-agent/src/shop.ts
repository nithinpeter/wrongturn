/** What the agent can reach. Production would back this with a database and a payments API. */
export interface Order {
  id: string;
  customerId: string;
  item: string;
  /** In dollars. */
  total: number;
  status: 'processing' | 'shipped' | 'delivered' | 'refunded';
  placedOn: string;
  deliveredOn?: string;
  finalSale?: boolean;
}

export interface Article {
  id: string;
  title: string;
  body: string;
}

export type RefundReason = 'changed-mind' | 'damaged' | 'wrong-item';

export interface Refund {
  orderId: string;
  reason: RefundReason;
  amount: number;
}

export interface Shop {
  listOrders(customerId: string): Promise<Order[]>;
  searchArticles(query: string): Promise<Pick<Article, 'id' | 'title'>[]>;
  readArticle(articleId: string): Promise<Article | undefined>;
  /** Throws when the order is not the customer's or cannot be refunded at all. */
  refund(customerId: string, orderId: string, reason: RefundReason): Promise<Refund>;
}
