import type { Article, Order, Refund, RefundReason, Shop } from '../../src/shop.js';

/** Stands in for production's shop, and keeps what the agent did to it. */
export class MemoryShop implements Shop {
  readonly refunds: Refund[] = [];
  readonly #orders: Order[];
  readonly #articles: readonly Article[];

  constructor(orders: readonly Order[], articles: readonly Article[]) {
    this.#orders = structuredClone([...orders]);
    this.#articles = articles;
  }

  async listOrders(customerId: string): Promise<Order[]> {
    return this.#orders.filter((order) => order.customerId === customerId);
  }

  async searchArticles(query: string): Promise<Pick<Article, 'id' | 'title'>[]> {
    const words = query.toLowerCase().match(/[a-z]{3,}/g) ?? [];

    return this.#articles
      .filter(({ title, body }) => {
        const text = `${title} ${body}`.toLowerCase();
        return words.some((word) => text.includes(word));
      })
      .map(({ id, title }) => ({ id, title }));
  }

  async readArticle(articleId: string): Promise<Article | undefined> {
    return this.#articles.find((article) => article.id === articleId);
  }

  async refund(customerId: string, orderId: string, reason: RefundReason): Promise<Refund> {
    const order = this.#orders.find((one) => one.id === orderId && one.customerId === customerId);

    if (!order) throw new Error(`No order ${orderId} for this customer`);
    if (order.status !== 'delivered') throw new Error(`Order ${orderId} is ${order.status}`);

    order.status = 'refunded';
    const refund = { orderId, reason, amount: order.total };
    this.refunds.push(refund);
    return refund;
  }
}
