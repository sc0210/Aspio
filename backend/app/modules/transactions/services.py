"""
Business logic service layer for transactions in the Aspiro personal finance application.
Handles complex business rules, auto-categorization, and transaction processing.
"""

from datetime import datetime, date, timedelta, timezone
from decimal import Decimal
from typing import Optional, List, Dict, Any, Tuple
import logging
import re
import uuid

from sqlalchemy.exc import IntegrityError

from app.core.exceptions import BusinessLogicException, ValidationException

from .repositories import (
    TransactionRepository,
    TransactionCategoryRepository,
    RecurringTransactionRepository,
)
from .models import (
    Transaction,
    TransactionType,
    TransactionWalletType,
    PaymentMethod,
    TransactionStatus,
    RecurringFrequency,
)
from .schemas import (
    TransactionCreate,
    TransactionUpdate,
    TransactionFilter,
    TransactionAnalytics,
    CategorizationSuggestion,
    AutoCategorizationResponse,
    BulkTransactionCreate,
    BulkTransactionResponse,
    RecurringTransactionUpdate,
)
from app.utils.datetime_helpers import business_day_of, business_today
from .subcategories import is_detail_of, listed_detail

logger = logging.getLogger(__name__)

# The catch-all an unknown category_name resolves to, per type. Both are in the
# fresh-install seed (scripts/seed/categories.sql); "Others" matches the LINE bot's.
UNKNOWN_CATEGORY_FALLBACK = {"expense": "Others", "income": "Other Income"}



# A streak longer than this reads as "365+": the query stays one bounded scan.
STREAK_WINDOW_DAYS = 366


def logging_streak(days: List[date], today: date) -> Dict[str, Any]:
    """Consecutive days with a row, ending today, or yesterday if today has none
    yet: a streak is not broken until a whole day passes without a record."""
    logged = set(days)
    logged_today = today in logged
    day = today if logged_today else today - timedelta(days=1)
    streak = 0
    while day in logged and streak <= STREAK_WINDOW_DAYS:
        streak += 1
        day -= timedelta(days=1)
    return {"current_streak": streak, "logged_today": logged_today}


class TransactionService:
    """Service for transaction business logic"""

    def __init__(
        self,
        transaction_repo: TransactionRepository,
        category_repo: TransactionCategoryRepository,
        recurring_repo: RecurringTransactionRepository,
    ):
        self.transaction_repo = transaction_repo
        self.category_repo = category_repo
        self.recurring_repo = recurring_repo
        self.categorization_service = CategorizationService(transaction_repo, category_repo)

    async def _ensure_category_id(self, data: Dict[str, Any]) -> str:
        """Ensure category_id exists, creating category if needed"""
        logger.info(f"🔍 _ensure_category_id called with data: {data}")

        # If category_id is provided, validate it exists in database
        if "category_id" in data and data["category_id"]:
            logger.info(f"🔍 Validating category_id: {data['category_id']}")
            try:
                # Verify the category actually exists
                category = await self.category_repo.get_by_id(data["category_id"])
                if category:
                    logger.info(f"✅ Valid category_id provided: {data['category_id']}")
                    return data["category_id"]
                else:
                    logger.warning(
                        f"⚠️ Invalid category_id provided: {data['category_id']}, will try category_name fallback"
                    )
            except Exception as e:
                logger.warning(
                    f"⚠️ Error validating category_id: {e}, will try category_name fallback"
                )

        # If category_name is provided, try to find or create category
        if "category_name" in data and data["category_name"]:
            logger.info(
                f"🔍 Looking up category by name: {data['category_name']}, type: {data.get('type', 'expense')}"
            )
            category = await self.category_repo.get_by_name(
                data["category_name"], data.get("type", "expense")
            )

            if category:
                logger.info(
                    f"✅ Found existing category by name: {data['category_name']} -> ID: {category.id}"
                )
                return str(category.id)

            # Categories are global and only admins add them, so an unknown name
            # from an ordinary request is not a reason to create one: that let any
            # account put text into every user's category list. Use the catch-all
            # instead, creating only that fixed name on a fresh install without it.
            txn_type = data.get("type", "expense")
            name = UNKNOWN_CATEGORY_FALLBACK.get(
                str(getattr(txn_type, "value", txn_type)).lower(), UNKNOWN_CATEGORY_FALLBACK["expense"]
            )
            fallback = await self.category_repo.get_by_name(name, txn_type)
            if not fallback:
                # Flushed in a savepoint and committed with the transaction, so a
                # concurrent first request winning the insert undoes only this row.
                try:
                    async with self.category_repo.db.begin_nested():
                        fallback = await self.category_repo.create_flush(
                            {"name": name, "type": txn_type, "color": "#6B7280", "icon": "receipt"}
                        )
                except IntegrityError:
                    fallback = await self.category_repo.get_by_name(name, txn_type)
                    if not fallback:
                        raise
            logger.info("Unknown category_name %r; using %r", data["category_name"], name)
            return str(fallback.id)

        # If no category info provided, use auto-categorization
        logger.warning(f"⚠️ No category_id or category_name provided, returning None")
        return None

    async def _checked_detail(self, category_id: Optional[str], value: str) -> Optional[str]:
        """A listed detail (Beauty) only under its own category (Shopping), else None.

        A row that resolved elsewhere — a "Dining, Beauty" import, a name that
        fell back to Others, an edit naming another category's detail — must
        not save "Dining · Beauty". Text that isn't a listed detail is returned
        unchanged: older rows carry free text the edit form keeps.
        """
        detail = listed_detail(value)
        if not detail:
            return value
        names = await self.category_repo.names_of(category_id) if category_id else ()
        return detail if is_detail_of(names, detail) else None

    async def create_transaction(
        self, transaction_data: TransactionCreate, user_id: str
    ) -> Dict[str, Any]:
        """Create a new transaction with auto-categorization"""

        # Convert to dict and add processing metadata
        data = transaction_data.model_dump()
        data["status"] = TransactionStatus.COMPLETED
        data["processed_at"] = datetime.now(timezone.utc)

        # Ensure category_id is set
        category_id = await self._ensure_category_id(data)

        # Auto-categorize if category_id not determined yet
        if not category_id and not data.get("reviewed_by_user", False):
            suggestion = await self.categorization_service.auto_categorize(
                description=data["description"],
                amount=data.get("amount"),
                merchant_name=data.get("merchant_name"),
                payment_method=data.get("payment_method"),
            )

            if (
                suggestion.primary_suggestion
                and suggestion.primary_suggestion.confidence >= 0.7
            ):
                category_id = suggestion.primary_suggestion.category_id
                data["auto_categorized"] = True
                data["categorization_confidence"] = (
                    suggestion.primary_suggestion.confidence
                )

        # Set the category_id
        if category_id:
            data["category_id"] = category_id
            if data.get("subcategory"):
                data["subcategory"] = await self._checked_detail(category_id, data["subcategory"])
        else:
            # Fallback: use a default "Other" category or raise error
            raise ValidationException(
                "Unable to determine transaction category",
                details={
                    "description": data.get("description"),
                    "merchant_name": data.get("merchant_name"),
                    "suggestion": "Please provide a valid category_id or category_name",
                },
            )

        # ⚠️ Remove category_name from data before creating transaction
        # (it's only used for lookup, not stored in the database)
        data.pop("category_name", None)

        # The row, its category's usage count and any loan balance it moves are one
        # commit: a payment that is saved must also have moved its loan, or neither.
        db = self.transaction_repo.db
        try:
            # The cap locks the loan, so it runs here: after the category work and
            # inside the rollback, never holding the lock over a failure.
            if data.get("loan_id") and data.get("type") == TransactionType.EXPENSE:
                cap = await self._loan_payment_cap(
                    str(data["loan_id"]),
                    Decimal(str(data.get("principal_portion") or data["amount"])),
                    user_id,
                )
                if cap is not None:
                    data["principal_portion"] = cap
            # Paid from a goal: the goal must hold the cash. Checked under the
            # goals' lock, taken after the loan's as update_transaction does, so
            # the two paths never wait on each other in opposite orders.
            data["goal_id"] = self._goal_uuid(data.get("goal_id"))
            if data["goal_id"]:
                await self._check_goal_spend(
                    user_id, data["goal_id"],
                    type_=data.get("type"),
                    wallet_type=data.get("wallet_type"),
                    amount=data["amount"],
                    currency=data.get("currency"),
                )
            transaction = await self.transaction_repo.create(data, user_id, commit=False)
            await self.category_repo.increment_usage(transaction.category_id, commit=False)
            if data.get("loan_id") and transaction.type == TransactionType.EXPENSE:
                reduction = data.get("principal_portion") or data["amount"]
                await self._apply_loan_payment(str(data["loan_id"]), Decimal(str(reduction)), user_id)
            await db.commit()
        except Exception:
            await db.rollback()
            raise

        # Log transaction creation
        logger.info(f"Transaction created: {transaction.id} for user: {user_id}")

        return {
            "transaction": transaction,
            "auto_categorized": data.get("auto_categorized", False),
            "categorization_confidence": data.get("categorization_confidence"),
        }

    async def create_transfer(
        self,
        user_id: str,
        from_wallet: str,
        to_wallet: str,
        amount: Decimal,
        currency: str,
        transaction_date: date,
        notes: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Create a wallet-to-wallet transfer (atomic operation).

        Creates two synchronized transactions (debit source, credit destination).
        Both wallets must be transaction wallets (life/emergency) — cash never
        lives in the Portfolio wallet, which holds invested assets only. To move
        cash into investments you buy a holding (which debits the Life Wallet).

        Args:
            user_id: User ID
            from_wallet: Source wallet type (life, emergency)
            to_wallet: Destination wallet type (life, emergency)
            amount: Transfer amount (always positive)
            currency: Currency code
            transaction_date: Date of transfer
            notes: Optional notes

        Returns:
            Dict with created transactions/holdings
        """
        from app.modules.transactions.models import TransactionWalletType

        logger.info(
            f"🔄 Creating transfer: {amount} {currency} from {from_wallet} to {to_wallet} for user {user_id}"
        )

        # Validation — cash only ever lives in transaction wallets (life/emergency).
        # "portfolio" is intentionally NOT a transfer target: the Portfolio wallet
        # holds invested assets only, never cash.
        valid_wallets = {e.value for e in TransactionWalletType}
        for field, value in [("from_wallet", from_wallet), ("to_wallet", to_wallet)]:
            if value not in valid_wallets:
                raise ValidationException(
                    f"Invalid {field}: '{value}'. Must be one of: {', '.join(sorted(valid_wallets))}",
                    details={field: value},
                )

        if from_wallet == to_wallet:
            raise ValidationException(
                "Cannot transfer to the same wallet",
                details={"from_wallet": from_wallet, "to_wallet": to_wallet},
            )

        if amount <= 0:
            raise ValidationException(
                "Transfer amount must be positive", details={"amount": float(amount)}
            )

        # Get or create "Transfer" category (EXPENSE type for debit transactions)
        transfer_category_expense = await self.category_repo.get_by_name(
            "Transfer", TransactionType.EXPENSE
        )
        if not transfer_category_expense:
            transfer_category_data = {
                "name": "Transfer",
                "type": TransactionType.EXPENSE,
                "color": "#6B7280",
                "icon": "🔄",
                "description": "Money transfers between wallets",
                "is_system": True,
            }
            transfer_category_expense = await self.category_repo.create(
                transfer_category_data
            )
            logger.info(f"Created 'Transfer' (EXPENSE) category")

        # Get or create "Transfer" category (INCOME type for credit transactions)
        transfer_category_income = await self.category_repo.get_by_name(
            "Transfer", TransactionType.INCOME
        )
        if not transfer_category_income:
            transfer_category_data = {
                "name": "Transfer",
                "type": TransactionType.INCOME,
                "color": "#6B7280",
                "icon": "🔄",
                "description": "Money transfers between wallets",
                "is_system": True,
            }
            transfer_category_income = await self.category_repo.create(
                transfer_category_data
            )
            logger.info(f"Created 'Transfer' (INCOME) category")

        created_items = []

        try:
            # === Step 1: Debit from source wallet ===
            source_description = (
                notes if notes
                else f"Transfer to {to_wallet.replace('_', ' ').title()} Wallet"
            )
            source_transaction_data = {
                "user_id": user_id,
                "type": TransactionType.EXPENSE,
                "wallet_type": from_wallet,
                "category_id": str(transfer_category_expense.id),
                "amount": amount,
                "currency": currency,
                "description": source_description,
                "notes": f"Transfer from {from_wallet.replace('_', ' ').title()} to {to_wallet.replace('_', ' ').title()}",
                "transaction_date": transaction_date,
                "payment_method": "bank_transfer",
                "status": TransactionStatus.COMPLETED,
                "processed_at": datetime.now(timezone.utc),
            }

            # Use flush (not commit) so both legs are in the same transaction
            source_transaction = await self.transaction_repo.create_flush(
                source_transaction_data, user_id
            )
            # Both legs share this as their transfer_group_id so the pair can
            # later be edited/deleted as one unit (see update_transfer /
            # delete_transaction).
            source_transaction.transfer_group_id = source_transaction.id
            created_items.append({"type": "transaction", "item": source_transaction})
            logger.info(f"✅ Flushed source transaction: {source_transaction.id}")

            # === Step 2: Credit to destination wallet ===
            # Both legs are transactions now (life/emergency only); the Portfolio
            # wallet never receives cash.
            dest_description = (
                notes if notes
                else f"Transfer from {from_wallet.replace('_', ' ').title()} Wallet"
            )
            dest_transaction_data = {
                "user_id": user_id,
                "type": TransactionType.INCOME,
                "wallet_type": to_wallet,
                "category_id": str(transfer_category_income.id),
                "amount": amount,
                "currency": currency,
                "description": dest_description,
                "notes": f"Transfer from {from_wallet.replace('_', ' ').title()} to {to_wallet.replace('_', ' ').title()}",
                "transaction_date": transaction_date,
                "payment_method": "bank_transfer",
                "status": TransactionStatus.COMPLETED,
                "processed_at": datetime.now(timezone.utc),
                "transfer_group_id": source_transaction.id,
            }

            dest_transaction = await self.transaction_repo.create_flush(
                dest_transaction_data, user_id
            )
            created_items.append({"type": "transaction", "item": dest_transaction})
            logger.info(f"✅ Flushed destination transaction: {dest_transaction.id}")

            # Single commit covers both legs — atomicity guaranteed
            await self.transaction_repo.db.commit()
            logger.info(f"✅ Transfer committed atomically: {len(created_items)} items")

            return {
                "success": True,
                "from_wallet": from_wallet,
                "to_wallet": to_wallet,
                "amount": float(amount),
                "currency": currency,
                "items": created_items,
            }

        except Exception as e:
            logger.error(f"❌ Transfer failed, rolling back: {str(e)}", exc_info=True)
            await self.transaction_repo.db.rollback()
            raise

    async def get_transfer(
        self, user_id: str, group_id: str
    ) -> Optional[Dict[str, Any]]:
        """Fetch both legs of a wallet transfer as a single editable unit."""
        legs = await self.transaction_repo.get_by_transfer_group(group_id, user_id)
        expense_leg = next((t for t in legs if t.type == TransactionType.EXPENSE), None)
        income_leg = next((t for t in legs if t.type == TransactionType.INCOME), None)
        if not expense_leg or not income_leg:
            return None

        return {
            "transfer_group_id": group_id,
            "from_wallet": expense_leg.wallet_type.value
            if hasattr(expense_leg.wallet_type, "value")
            else expense_leg.wallet_type,
            "to_wallet": income_leg.wallet_type.value
            if hasattr(income_leg.wallet_type, "value")
            else income_leg.wallet_type,
            "amount": float(expense_leg.amount),
            "currency": expense_leg.currency,
            "transaction_date": expense_leg.transaction_date.isoformat(),
            "notes": expense_leg.notes,
        }

    async def update_transfer(
        self,
        user_id: str,
        group_id: str,
        from_wallet: str,
        to_wallet: str,
        amount: Decimal,
        currency: str,
        transaction_date: date,
        notes: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Update both legs of an existing wallet transfer atomically.

        Mirrors create_transfer's validation and atomicity: the two rows
        linked by transfer_group_id are rewritten together (wallet_type,
        amount, currency, date) so there is no path that leaves the wallets
        unbalanced by editing only one leg.
        """
        from app.modules.transactions.models import TransactionWalletType

        valid_wallets = {e.value for e in TransactionWalletType}
        for field, value in [("from_wallet", from_wallet), ("to_wallet", to_wallet)]:
            if value not in valid_wallets:
                raise ValidationException(
                    f"Invalid {field}: '{value}'. Must be one of: {', '.join(sorted(valid_wallets))}",
                    details={field: value},
                )

        if from_wallet == to_wallet:
            raise ValidationException(
                "Cannot transfer to the same wallet",
                details={"from_wallet": from_wallet, "to_wallet": to_wallet},
            )

        if amount <= 0:
            raise ValidationException(
                "Transfer amount must be positive", details={"amount": float(amount)}
            )

        legs = await self.transaction_repo.get_by_transfer_group(group_id, user_id)
        expense_leg = next((t for t in legs if t.type == TransactionType.EXPENSE), None)
        income_leg = next((t for t in legs if t.type == TransactionType.INCOME), None)
        if not expense_leg or not income_leg:
            raise ValidationException(
                "Transfer not found or already deleted",
                details={"transfer_group_id": group_id},
            )

        fixed_notes = f"Transfer from {from_wallet.replace('_', ' ').title()} to {to_wallet.replace('_', ' ').title()}"
        source_description = (
            notes if notes else f"Transfer to {to_wallet.replace('_', ' ').title()} Wallet"
        )
        dest_description = (
            notes if notes else f"Transfer from {from_wallet.replace('_', ' ').title()} Wallet"
        )

        try:
            await self.transaction_repo.update_flush(
                str(expense_leg.id),
                user_id,
                {
                    "wallet_type": from_wallet,
                    "amount": amount,
                    "currency": currency,
                    "transaction_date": transaction_date,
                    "description": source_description,
                    "notes": fixed_notes,
                },
            )
            await self.transaction_repo.update_flush(
                str(income_leg.id),
                user_id,
                {
                    "wallet_type": to_wallet,
                    "amount": amount,
                    "currency": currency,
                    "transaction_date": transaction_date,
                    "description": dest_description,
                    "notes": fixed_notes,
                },
            )
            await self.transaction_repo.db.commit()
            logger.info(f"✅ Transfer {group_id} updated atomically")
        except Exception as e:
            logger.error(f"❌ Transfer update failed, rolling back: {str(e)}", exc_info=True)
            await self.transaction_repo.db.rollback()
            raise

        return {
            "success": True,
            "transfer_group_id": group_id,
            "from_wallet": from_wallet,
            "to_wallet": to_wallet,
            "amount": float(amount),
            "currency": currency,
        }

    async def get_transaction(self, transaction_id: str, user_id: str):
        """Get transaction by ID"""
        return await self.transaction_repo.get_by_id(transaction_id, user_id)

    async def get_transactions(
        self,
        user_id: str,
        filter_params: Optional[TransactionFilter] = None,
        page: int = 1,
        limit: int = 20,
        sort_by: str = "transaction_date",
        sort_order: str = "desc",
    ) -> Dict[str, Any]:
        """Get paginated transactions with filtering"""

        transactions, total = await self.transaction_repo.get_all(
            user_id=user_id,
            filter_params=filter_params,
            page=page,
            limit=limit,
            sort_by=sort_by,
            sort_order=sort_order,
        )

        total_pages = (total + limit - 1) // limit

        return {
            "transactions": transactions,
            "total": total,
            "page": page,
            "limit": limit,
            "total_pages": total_pages,
            "has_next": page < total_pages,
            "has_previous": page > 1,
        }

    async def update_transaction(
        self, transaction_id: str, user_id: str, update_data: TransactionUpdate
    ):
        """Update a transaction with category resolution"""

        data = update_data.model_dump(exclude_unset=True)

        # The row as stored, read once: several guards below compare against it.
        _stored: list = []

        async def stored_row():
            if not _stored:
                _stored.append(await self.transaction_repo.get_by_id(transaction_id, user_id))
            return _stored[0]
        logger.info(f"🔍 UPDATE TRANSACTION - Incoming data: {data}")

        # ✅ Ensure category_id is resolved (handles category_name if provided)
        if "category_id" in data or "category_name" in data:
            logger.info(
                f"🔍 UPDATE TRANSACTION - Before category resolution: category_id={data.get('category_id')}, category_name={data.get('category_name')}"
            )
            # An edit rarely resends the type; resolve the name against the
            # stored one so an income row does not get an expense category.
            lookup = data
            if data.get("category_name") and "type" not in data:
                stored = await stored_row()
                if stored:
                    lookup = {**data, "type": stored.type}
            category_id = await self._ensure_category_id(lookup)
            logger.info(
                f"🔍 UPDATE TRANSACTION - After _ensure_category_id: category_id={category_id}"
            )

            if category_id:
                data["category_id"] = category_id
                data["reviewed_by_user"] = True
                data["auto_categorized"] = False
                data["categorization_confidence"] = None
                logger.info(f"✅ UPDATE TRANSACTION - Set category_id to {category_id}")
                # A subcategory is a detail of its category (Beauty under Shopping).
                # A writer that moves the row to another category without naming a
                # detail (bulk reassign, the API) must not leave "Dining · Beauty".
                # Compared by name, not id: some names have duplicate global rows,
                # and re-sending "Dining" may resolve to the other Dining row.
                if "subcategory" not in data:
                    stored = await stored_row()
                    if stored is not None and stored.subcategory and str(stored.category_id) != str(category_id):
                        old_cat = await self.category_repo.get_by_id(str(stored.category_id))
                        new_cat = await self.category_repo.get_by_id(str(category_id))
                        if not (old_cat and new_cat and old_cat.name.lower() == new_cat.name.lower()):
                            data["subcategory"] = None
            else:
                logger.warning(
                    f"⚠️ UPDATE TRANSACTION - _ensure_category_id returned None!"
                )

            # Remove category_name from data (not a database field)
            data.pop("category_name", None)

        if listed_detail(data.get("subcategory")):
            category_id = data.get("category_id")
            if not category_id:
                stored = await stored_row()
                category_id = stored.category_id if stored is not None else None
            data["subcategory"] = await self._checked_detail(category_id, data["subcategory"])

        # The cash side of a holding: its money follows the holding. Changing it here
        # would leave the lot's cost basis and the Life Wallet disagreeing, so only
        # what is the row's own (description, tags, notes, payment method) may change.
        # Values resent unchanged pass, so a form that sends every field still saves.
        if self._HOLDING_OWNED_FIELDS & data.keys():
            stored = await stored_row()
            if stored is not None and stored.holding_id is not None:
                changed = [
                    field for field in self._HOLDING_OWNED_FIELDS & data.keys()
                    if not self._same_value(getattr(stored, field), data[field])
                ]
                if changed:
                    raise BusinessLogicException(
                        "This entry is the cash side of a portfolio holding. Edit the "
                        "holding on Portfolio to change its amount, date or wallet.",
                        details={"fields": sorted(changed)},
                    )

        # A share of a bill split with a peer: its money follows the split while
        # the split is open, so only the row's own fields (description, notes,
        # tags, category, payment method) change here. Nor may it gain or lose a
        # loan: accepting or cancelling resizes the row, which would leave the
        # loan's balance out of step.
        if (self._HOLDING_OWNED_FIELDS | {"loan_id", "goal_id"}) & data.keys():
            stored = await stored_row()
            if stored is not None and await self._split_is_open(stored):
                changed = [
                    field for field in self._HOLDING_OWNED_FIELDS & data.keys()
                    if not self._same_value(getattr(stored, field), data[field])
                ]
                for link in ("loan_id", "goal_id"):
                    if link in data and (str(data[link]) if data[link] else None) != (
                            str(getattr(stored, link)) if getattr(stored, link) else None):
                        changed.append(link)
                if changed:
                    raise BusinessLogicException(
                        "This entry is your share of a bill split with your partner. "
                        "Change the split on Savings to change its amount or date.",
                        details={"fields": sorted(changed)},
                    )

        # Treat an empty loan_id as an explicit "unlink" (restore the balance).
        if "loan_id" in data and not data["loan_id"]:
            data["loan_id"] = None

        # Only snapshot the pre-update loan effect when an edit could actually shift
        # a loan balance (link/unlink, amount, or type). Ordinary edits (description,
        # category, tags…) skip the extra fetch and the sync entirely.
        loan_relevant = bool({"loan_id", "amount", "type"} & data.keys())
        existing = (
            await self._lock_for_loan_edit(transaction_id, user_id, data.get("loan_id"))
            if loan_relevant
            else None
        )
        old_loan_id = str(existing.loan_id) if existing and existing.loan_id else None
        old_is_expense = bool(existing and existing.type == TransactionType.EXPENSE)
        old_reduction = (
            Decimal(str(existing.principal_portion or existing.amount))
            if existing
            else Decimal("0")
        )

        if existing:
            next_loan_id = data["loan_id"] if "loan_id" in data else old_loan_id
            next_type = data.get("type", existing.type)
            next_amount = Decimal(str(data.get("amount", existing.amount)))
            next_reduction = next_amount
            if existing.principal_portion:
                # The principal part of a payment can never be more than the payment:
                # lowering a capped 3,200 payment to 2,000 takes 2,000 off, not 3,000.
                next_reduction = min(Decimal(str(existing.principal_portion)), next_amount)
                if next_reduction != existing.principal_portion:
                    data["principal_portion"] = next_reduction
            if next_loan_id and next_type == TransactionType.EXPENSE:
                # This row's current payment is already off the balance; it comes
                # back before the new one goes on.
                same_payment = old_loan_id == str(next_loan_id) and old_is_expense
                cap = await self._loan_payment_cap(
                    str(next_loan_id),
                    next_reduction,
                    user_id,
                    already_applied=old_reduction if same_payment else Decimal("0"),
                )
                if cap is not None:
                    data["principal_portion"] = cap

        logger.info(f"🔍 UPDATE TRANSACTION - Final data before repo.update: {data}")
        # The row and the loan balance moves it causes are one commit (see create).
        db = self.transaction_repo.db
        try:
            if "goal_id" in data:
                data["goal_id"] = self._goal_uuid(data["goal_id"])
            # A row paid from a goal (or becoming one) must still fit the goal's
            # reserve after the edit. Its own current spend is already off the
            # reserve, so it counts as room. The edit form resends every field,
            # so only a value that actually changes re-checks: renaming a row
            # must not be refused because an exchange rate moved since.
            goal_fields = {"goal_id", "amount", "currency", "type", "wallet_type"} & data.keys()
            if goal_fields:
                stored = await stored_row()
                if stored is not None:
                    next_goal = data["goal_id"] if "goal_id" in data else stored.goal_id
                    goal_changed = (str(next_goal) if next_goal else None) != (
                        str(stored.goal_id) if stored.goal_id else None)
                    values_changed = any(
                        not self._same_value(getattr(stored, f), data[f])
                        for f in goal_fields - {"goal_id"}
                    )
                    if goal_changed and stored.holding_id is not None:
                        # Which goal paid for a holding follows the holding.
                        raise BusinessLogicException(
                            "This entry is the cash side of a portfolio holding; "
                            "the goal that paid for it is the holding's."
                        )
                    # A sale's proceeds returning to a goal: income in Life before
                    # and after the edit. Anything else linked to a goal must pass
                    # the expense rule (an expense turned income would credit the
                    # goal twice; proceeds moved out of Life would be reserved
                    # cash that is not in Life).
                    def _val(v):
                        return str(getattr(v, "value", v) or "").lower()

                    is_proceeds = (
                        not goal_changed
                        and _val(stored.type) == TransactionType.INCOME.value
                        and _val(data.get("type", stored.type)) == TransactionType.INCOME.value
                        and _val(data.get("wallet_type", stored.wallet_type)) == TransactionWalletType.LIFE.value
                    )
                    if next_goal and (goal_changed or values_changed) and not is_proceeds:
                        already = Decimal("0")
                        if stored.goal_id and str(stored.goal_id) == str(next_goal):
                            already = await self._goal_spend_twd(
                                stored.type, stored.amount, stored.currency
                            )
                        await self._check_goal_spend(
                            user_id, next_goal,
                            type_=data.get("type", stored.type),
                            wallet_type=data.get("wallet_type", stored.wallet_type),
                            amount=data.get("amount", stored.amount),
                            currency=data.get("currency", stored.currency),
                            holding_id=stored.holding_id,
                            transfer_group_id=stored.transfer_group_id,
                            already_spent=already,
                        )
            transaction = await self.transaction_repo.update(transaction_id, user_id, data, commit=False)

            if transaction:
                if "category_id" in data:
                    await self.category_repo.increment_usage(transaction.category_id, commit=False)

                # Re-sync the loan balance: reverse the old effect, apply the new one.
                if loan_relevant:
                    new_loan_id = str(transaction.loan_id) if transaction.loan_id else None
                    new_is_expense = transaction.type == TransactionType.EXPENSE
                    new_reduction = Decimal(str(transaction.principal_portion or transaction.amount))
                    if (
                        old_loan_id != new_loan_id
                        or old_reduction != new_reduction
                        or old_is_expense != new_is_expense
                    ):
                        if old_loan_id and old_is_expense:
                            await self._apply_loan_payment(old_loan_id, -old_reduction, user_id)
                        if new_loan_id and new_is_expense:
                            await self._apply_loan_payment(new_loan_id, new_reduction, user_id)
            await db.commit()
        except Exception:
            await db.rollback()
            raise

        logger.info(f"Transaction updated: {transaction_id} by user: {user_id}")

        return transaction

    # Fields of a holding-linked row that only the holding may change.
    _HOLDING_OWNED_FIELDS = frozenset({"amount", "currency", "type", "wallet_type", "transaction_date"})

    @staticmethod
    def _same_value(stored, incoming) -> bool:
        """Equal as stored: Decimal amounts, enum values, days, currency codes in any case."""
        if stored is None or incoming is None:
            return stored is incoming
        if isinstance(stored, Decimal):
            return stored == Decimal(str(incoming))
        if isinstance(stored, (date, datetime)) or isinstance(incoming, (date, datetime)):
            # The column is a day; compare days, whatever form the client sent.
            def as_day(value):
                if isinstance(value, datetime):
                    return business_day_of(value)
                if isinstance(value, date):
                    return value
                text = str(value)
                if len(text) > 10:
                    # A timestamp is read in business time, like a datetime above.
                    return business_day_of(datetime.fromisoformat(text.replace("Z", "+00:00")))
                return date.fromisoformat(text)
            return as_day(stored) == as_day(incoming)
        stored_value = getattr(stored, "value", stored)
        incoming_value = getattr(incoming, "value", incoming)
        if isinstance(stored_value, str) and isinstance(incoming_value, str):
            return stored_value.upper() == incoming_value.upper()
        return stored_value == incoming_value

    async def _split_is_open(self, transaction) -> bool:
        """Whether this row is a share of a split still proposed or active."""
        if transaction is None or getattr(transaction, "peer_split_share_id", None) is None:
            return False
        from sqlalchemy import select

        from app.modules.peers.models import PeerSplit, PeerSplitShare, SplitStatus

        status_ = (await self.transaction_repo.db.execute(
            select(PeerSplit.status)
            .join(PeerSplitShare, PeerSplitShare.split_id == PeerSplit.id)
            .where(PeerSplitShare.id == transaction.peer_split_share_id)
        )).scalar_one_or_none()
        return status_ in (SplitStatus.PROPOSED.value, SplitStatus.ACTIVE.value)

    async def holding_sole_purchase(self, transaction) -> Optional[bool]:
        """Whether editing this row's holding rewrites this row (None: no holding)."""
        if transaction is None or transaction.holding_id is None:
            return None
        _, legs, offsetting = await self.transaction_repo.holding_purchase_legs(
            transaction.holding_id, str(transaction.user_id)
        )
        return self.transaction_repo.is_sole_purchase_leg(transaction, legs, offsetting)

    async def logging_streak(self, user_id: str) -> Dict[str, Any]:
        """Days in a row with something recorded, for the home page."""
        today = business_today()
        days = await self.transaction_repo.logged_days(
            str(user_id), today - timedelta(days=STREAK_WINDOW_DAYS)
        )
        return logging_streak(days, today)

    async def set_day_order(self, user_id: str, day: date, ids: List[str]) -> List[str]:
        """Order one day's rows as the user dragged them (#478); see the repository."""
        return await self.transaction_repo.set_day_order(str(user_id), day, ids)

    async def delete_transaction(self, transaction_id: str, user_id: str) -> bool:
        """Soft delete a transaction"""
        # Fetch before deleting so we can reverse any loan balance change
        existing = await self._lock_for_loan_edit(transaction_id, user_id)

        # The cash side of a holding goes with the holding (DELETE
        # /portfolio/holdings/{id} removes its linked rows). Deleting it alone would
        # leave the holding counted in Total Asset with no money ever spent on it.
        if existing is not None and existing.holding_id is not None:
            raise BusinessLogicException(
                "This entry is the cash side of a portfolio holding. Delete the "
                "holding on Portfolio, which removes this entry with it.",
            )

        if existing is not None and await self._split_is_open(existing):
            raise BusinessLogicException(
                "This entry is your share of a bill split with your partner. On "
                "Savings, withdraw the split (before they answer) or, if you paid, cancel it.",
            )

        # The delete, the loan balance it restores and a transfer's other leg are one
        # commit: no half-deleted transfer, no deleted payment still off its loan.
        db = self.transaction_repo.db
        try:
            success = await self.transaction_repo.soft_delete(transaction_id, user_id, commit=False)

            if success:
                # Reverse the loan balance reduction if this was a linked loan expense
                if (
                    existing
                    and existing.loan_id
                    and existing.type == TransactionType.EXPENSE
                ):
                    restore = existing.principal_portion or existing.amount
                    await self._apply_loan_payment(
                        str(existing.loan_id), -Decimal(str(restore)), user_id
                    )

                # Cascade-delete the sibling leg of a wallet transfer so neither
                # side is left as an orphaned half-transaction.
                if existing and existing.transfer_group_id:
                    siblings = await self.transaction_repo.get_by_transfer_group(
                        str(existing.transfer_group_id), user_id
                    )
                    for sibling in siblings:
                        if str(sibling.id) != str(transaction_id):
                            await self.transaction_repo.soft_delete(
                                str(sibling.id), user_id, commit=False
                            )
            await db.commit()
        except Exception:
            await db.rollback()
            raise

        if success:
            logger.info(f"Transaction deleted: {transaction_id} by user: {user_id}")

        return success

    @staticmethod
    def _goal_uuid(value) -> Optional[uuid.UUID]:
        """A goal id from the API ('' or None unlinks) as a UUID."""
        if not value:
            return None
        try:
            return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
        except ValueError:
            raise ValidationException("Invalid goal id", details={"goal_id": str(value)})

    async def _goal_spend_twd(self, type_, amount, currency) -> Decimal:
        """What a row takes from its goal's reserve, in TWD (expenses only)."""
        if getattr(type_, "value", type_) != TransactionType.EXPENSE.value:
            return Decimal("0")
        from app.utils.fx_sql import to_twd, twd_rates_for

        rates = await twd_rates_for(self.transaction_repo.db, [currency or "TWD"])
        return to_twd(Decimal(str(amount)), currency, rates)

    async def _check_goal_spend(
        self,
        user_id: str,
        goal_id,
        *,
        type_,
        wallet_type,
        amount,
        currency,
        holding_id=None,
        transfer_group_id=None,
        already_spent: Decimal = Decimal("0"),
    ) -> None:
        """Reject a goal link the goal's reserved cash cannot cover.

        Goal cash is reserved inside the Life Wallet (goals/reservations.py), so
        only a Life expense can spend it, and only up to what the goal holds:
        spending more would quietly take the excess from another goal's money.
        """
        from app.modules.goals.reservations import assert_goal_can_cover

        if getattr(type_, "value", type_) != TransactionType.EXPENSE.value:
            raise ValidationException("Only an expense can be paid from a goal")
        wallet = getattr(wallet_type, "value", wallet_type) or TransactionWalletType.LIFE.value
        if str(wallet).lower() != TransactionWalletType.LIFE.value:
            raise ValidationException(
                "Goal money is reserved in the Life Wallet; pay it from Life"
            )
        if holding_id or transfer_group_id:
            raise ValidationException(
                "A transfer or an investment purchase cannot be paid from a goal"
            )
        await assert_goal_can_cover(
            self.transaction_repo.db, user_id, self._goal_uuid(goal_id),
            await self._goal_spend_twd(type_, amount, currency),
            already=already_spent, otherwise="pay without the goal",
        )

    async def _get_loan(self, loan_id: str, user_id: str):
        """The loan, locked until this request commits (every caller moves its balance)."""
        import uuid as _uuid
        from app.modules.loans.repositories import DebtAccountRepository

        return await DebtAccountRepository(self.transaction_repo.db).get_by_id(
            _uuid.UUID(str(user_id)), _uuid.UUID(str(loan_id)), for_update=True
        )

    async def _lock_for_loan_edit(
        self, transaction_id: str, user_id: str, next_loan_id: Optional[str] = None
    ):
        """Read a row for an edit that can move loan balances, under the right locks.

        Every writer locks in one order, loans by id and then the transaction row
        (LoanService locks the loan before its payment row too), so two requests
        never wait on each other in a cycle. The row is re-read under its lock, so
        the amount reversed is the one actually stored, not a copy read earlier.
        """
        first = await self.transaction_repo.get_by_id(transaction_id, user_id)
        if first is None:
            return None
        loan_ids = sorted({str(x) for x in (first.loan_id, next_loan_id) if x})
        for loan_id in loan_ids:
            await self._get_loan(loan_id, user_id)
        row = await self.transaction_repo.get_by_id(transaction_id, user_id, for_update=True)
        if row is not None and row.loan_id and str(row.loan_id) not in loan_ids:
            # Relinked by another request between the two reads; its loan is unlocked.
            raise ValueError("This transaction was changed by another request. Try again.")
        return row

    async def _loan_payment_cap(
        self,
        loan_id: str,
        reduction: Decimal,
        user_id: str,
        already_applied: Decimal = Decimal("0"),
    ) -> Optional[Decimal]:
        """The principal to record when a linked payment is bigger than what is left.

        The form has no principal field, so a final payment that includes interest
        (3,200 against 3,000 left) is normal. _apply_loan_payment clamps the balance
        at 0, and without recording what actually came off, deleting the payment
        later added the full 3,200 back. Returns None when the payment fits.
        """
        loan = await self._get_loan(loan_id, user_id)
        if loan is None:
            return None
        room = loan.current_balance + already_applied
        if room <= 0:
            raise ValueError(f"{loan.name} is already paid off")
        return room if reduction > room else None

    async def _apply_loan_payment(
        self, loan_id: str, reduction: Decimal, user_id: str
    ) -> None:
        """Increase or decrease a loan's current_balance by `reduction`.

        Positive reduction = payment (balance goes down).
        Negative reduction = reversal (balance goes back up).
        Only flushes; create/update/delete_transaction commit it with the row.
        """
        from app.modules.loans.models import LoanStatus

        db = self.transaction_repo.db
        loan = await self._get_loan(loan_id, user_id)
        if not loan:
            logger.warning(f"Loan {loan_id} not found for balance sync — skipping")
            return

        new_balance = (loan.current_balance - reduction).quantize(Decimal("0.01"))
        # Clamp to [0, principal_amount] to avoid negative or over-restored balances
        loan.current_balance = max(
            Decimal("0.00"), min(new_balance, loan.principal_amount)
        )

        if loan.current_balance <= 0 and reduction > 0:
            loan.current_balance = Decimal("0.00")
            loan.status = LoanStatus.PAID_OFF
            logger.info(f"Loan {loan_id} fully paid off via transaction")
        elif loan.status == LoanStatus.PAID_OFF and reduction < 0:
            # Reversal of a payment that triggered paid-off — re-activate
            loan.status = LoanStatus.ACTIVE

        # Flushed, not committed: the caller commits it with the row that moved it.
        await db.flush()
        logger.info(
            f"Loan {loan_id} balance updated by -{reduction}: new_balance={loan.current_balance}"
        )

    async def bulk_create_transactions(
        self, bulk_data: BulkTransactionCreate, user_id: str
    ) -> BulkTransactionResponse:
        """Bulk create transactions with validation and error handling"""

        created_transactions = []
        errors = []
        skipped = 0

        for i, transaction_data in enumerate(bulk_data.transactions):
            try:
                # Check for duplicates if enabled
                if bulk_data.skip_duplicates:
                    is_duplicate = await self._check_duplicate_transaction(
                        user_id, transaction_data
                    )
                    if is_duplicate:
                        skipped += 1
                        continue

                # Create transaction
                result = await self.create_transaction(transaction_data, user_id)
                created_transactions.append(result["transaction"])

            except Exception as e:
                logger.error(f"Error creating transaction {i}: {str(e)}")
                errors.append(
                    {
                        "index": i,
                        "error": str(e),
                        # mode="json" — this gets persisted into a JSON column
                        # (see ImportExportService.import_csv); the default
                        # model_dump() leaves Decimal/date objects raw, which
                        # crashes json serialization and rolls back the whole
                        # batch (losing any rows that succeeded before it).
                        "transaction_data": transaction_data.model_dump(mode="json"),
                    }
                )

        return BulkTransactionResponse(
            total_requested=len(bulk_data.transactions),
            successful=len(created_transactions),
            failed=len(errors),
            skipped=skipped,
            created_transactions=created_transactions,
            errors=errors,
        )

    async def get_analytics(
        self,
        user_id: str,
        date_from: Optional[date] = None,
        date_to: Optional[date] = None,
    ) -> TransactionAnalytics:
        """Get comprehensive transaction analytics with caching"""

        # Default to last 12 months if no dates provided
        if not date_to:
            date_to = business_today()
        if not date_from:
            date_from = date_to - timedelta(days=365)

        # These six queries all run on this request's single AsyncSession, so
        # they must run one at a time. Gathering them was not just a no-op — a
        # session that has not yet checked out a connection raises
        # "This session is provisioning a new connection; concurrent operations
        # are not permitted" and 500s the endpoint, and the half-opened
        # transaction then breaks session teardown too. An AsyncSession is not
        # a concurrency primitive; parallelising these would mean a session per
        # query, and it does not pay: measured against the heaviest account
        # (2,641 transactions) the whole set is ~12ms sequential versus ~14ms
        # with five pooled connections, because the checkout costs more than
        # the queries do.
        summary = await self.transaction_repo.get_summary(user_id, date_from, date_to)
        category_breakdown = await self.transaction_repo.get_category_breakdown(
            user_id, date_from, date_to
        )
        monthly_trends = await self.transaction_repo.get_monthly_trends(user_id, 12)
        payment_breakdown = await self.transaction_repo.get_payment_method_breakdown(
            user_id, date_from, date_to
        )
        top_merchants = await self.transaction_repo.get_top_merchants(
            user_id, date_from, date_to, 10
        )

        # Add period info to summary
        summary.update({"period_start": date_from, "period_end": date_to})

        # Per currency, natively and in TWD. This was one row labelled USD
        # holding the summary's TWD total.
        currency_breakdown = await self.transaction_repo.get_currency_breakdown(
            user_id, date_from, date_to
        )

        analytics = TransactionAnalytics(
            summary=summary,
            category_breakdown=category_breakdown,
            monthly_trends=monthly_trends,
            payment_method_breakdown=payment_breakdown,
            top_merchants=top_merchants,
            currency_breakdown=currency_breakdown,
        )

        return analytics

    async def get_page_stats(
        self,
        user_id: str,
        filter_params: TransactionFilter,
    ) -> Dict[str, Any]:
        """Aggregate stats for the transactions page, normalized to TWD.

        Replaces the frontend's fetch-all-then-reduce approach: per-currency sums
        come from single aggregate queries and are converted with live FX rates,
        matching the client's old toTWD() normalization.
        """
        from app.utils.exchange_rate_service import ExchangeRateService

        fx = ExchangeRateService(self.transaction_repo.db)

        # Breakdown for the category dropdown ignores the category/wallet filters
        # (mirrors the old client behavior of deriving it from the raw fetch).
        # `exclude_transfers` is cleared too: the dropdown lists what the user can
        # filter BY, so hiding transfers from the totals must not also take the
        # Transfer chip off the panel — with it selected, that left every card at
        # NT$0 and no way to unselect from the panel.
        dropdown_filters = filter_params.model_copy(
            update={"category_ids": None, "wallet_type": None, "exclude_transfers": False}
        )
        expense_filters = filter_params.model_copy(
            update={"type": TransactionType.EXPENSE}
        )
        # If the user is filtering to a non-expense type, the expense breakdown
        # must be empty — the pie has to agree with the (type-filtered) stat
        # cards, not silently override the filter.
        expense_breakdown_applies = (
            filter_params.type is None
            or filter_params.type == TransactionType.EXPENSE
        )

        # Sequential on purpose: these five aggregates share one AsyncSession,
        # which is not safe for concurrent use. Each is a single indexed query.
        summary_rows = await self.transaction_repo.get_filtered_summary(
            user_id, filter_params
        )
        dropdown_breakdown = await self.transaction_repo.get_filtered_category_breakdown(
            user_id, dropdown_filters
        )
        expense_breakdown = (
            await self.transaction_repo.get_filtered_category_breakdown(
                user_id, expense_filters
            )
            if expense_breakdown_applies
            else []
        )
        top_expense_rows = await self.transaction_repo.get_top_transactions(
            user_id, filter_params, TransactionType.EXPENSE, limit=20
        )
        top_income_rows = await self.transaction_repo.get_top_transactions(
            user_id, filter_params, TransactionType.INCOME, limit=20
        )

        # Resolve each distinct currency's rate once
        currencies = {row["currency"] for row in summary_rows}
        currencies.update(row["currency"] for row in dropdown_breakdown)
        currencies.update(row["currency"] for row in expense_breakdown)
        currencies.update(t.currency for t in top_expense_rows)
        currencies.update(t.currency for t in top_income_rows)

        rates: Dict[str, Decimal] = {}
        for cur in currencies:
            rate = await fx.get_exchange_rate(cur or "TWD", "TWD")
            rates[cur] = rate if rate is not None else Decimal("1")

        def to_twd(amount: Decimal, currency: str) -> float:
            return float((amount or Decimal("0")) * rates.get(currency, Decimal("1")))

        total_income = sum(to_twd(r["income"], r["currency"]) for r in summary_rows)
        total_expenses = sum(to_twd(r["expenses"], r["currency"]) for r in summary_rows)
        total_amount = sum(to_twd(r["total_amount"], r["currency"]) for r in summary_rows)
        transaction_count = sum(r["transaction_count"] for r in summary_rows)

        def merge_breakdown(rows: List[dict]) -> List[dict]:
            merged: Dict[tuple, dict] = {}
            for row in rows:
                key = (row["category"], row["type"])
                if key not in merged:
                    merged[key] = {
                        "category": row["category"],
                        "type": row["type"],
                        "amount": 0.0,
                    }
                merged[key]["amount"] += to_twd(row["amount"], row["currency"])
            return sorted(merged.values(), key=lambda r: r["amount"], reverse=True)

        def top_by_twd(rows: List[Transaction], limit: int = 5) -> List[Transaction]:
            return sorted(
                rows, key=lambda t: to_twd(t.amount, t.currency), reverse=True
            )[:limit]

        return {
            "stats": {
                "total_income": total_income,
                "total_expenses": total_expenses,
                "net_income": total_income - total_expenses,
                "transaction_count": transaction_count,
                "avg_transaction_amount": (
                    total_amount / transaction_count if transaction_count else 0.0
                ),
            },
            "category_breakdown": merge_breakdown(dropdown_breakdown),
            "expense_category_breakdown": merge_breakdown(expense_breakdown),
            "top_expenses": top_by_twd(top_expense_rows),
            "top_income": top_by_twd(top_income_rows),
            "currency": "TWD",
        }

    async def _check_duplicate_transaction(
        self, user_id: str, transaction_data: TransactionCreate
    ) -> bool:
        """Check if a similar transaction already exists"""

        # Look for transactions with same amount, date, and similar description
        filter_params = TransactionFilter(
            amount_min=transaction_data.amount,
            amount_max=transaction_data.amount,
            date_from=transaction_data.transaction_date,
            date_to=transaction_data.transaction_date,
            search=transaction_data.description[:50],  # Partial description match
        )

        transactions, _ = await self.transaction_repo.get_all(
            user_id=user_id, filter_params=filter_params, limit=5
        )

        # Check for exact matches
        for transaction in transactions:
            if (
                transaction.amount == transaction_data.amount
                and transaction.transaction_date == transaction_data.transaction_date
                and transaction.description.lower()
                == transaction_data.description.lower()
            ):
                return True

        return False


class CategorizationService:
    """Service for automatic transaction categorization"""

    def __init__(
        self,
        transaction_repo: TransactionRepository,
        category_repo: TransactionCategoryRepository,
    ):
        self.transaction_repo = transaction_repo
        self.category_repo = category_repo

        # Merchant patterns for categorization
        self.merchant_patterns = {
            # Food & Dining
            "food_dining": [
                r"restaurant",
                r"cafe",
                r"coffee",
                r"pizza",
                r"burger",
                r"mcdonald",
                r"kfc",
                r"subway",
                r"starbucks",
                r"grab.*food",
                r"foodpanda",
                r"deliveroo",
                r"uber.*eats",
                r"zomato",
                r"老字号",
                r"茶餐厅",
            ],
            # Groceries
            "groceries": [
                r"supermarket",
                r"grocery",
                r"market",
                r"fairprice",
                r"cold storage",
                r"giant",
                r"tesco",
                r"carrefour",
                r"walmart",
                r"aeon",
                r"超市",
                r"便利店",
            ],
            # Transportation
            "transportation": [
                r"uber",
                r"grab",
                r"taxi",
                r"bus",
                r"mrt",
                r"train",
                r"parking",
                r"petrol",
                r"gas station",
                r"shell",
                r"caltex",
                r"esso",
                r"出租车",
            ],
            # Shopping
            "shopping": [
                r"mall",
                r"shopping",
                r"lazada",
                r"shopee",
                r"amazon",
                r"uniqlo",
                r"h&m",
                r"zara",
                r"nike",
                r"adidas",
                r"apple store",
                r"商场",
            ],
            # Healthcare
            "healthcare": [
                r"clinic",
                r"hospital",
                r"pharmacy",
                r"doctor",
                r"dental",
                r"guardian",
                r"watsons",
                r"医院",
                r"诊所",
                r"药店",
            ],
            # Utilities
            "utilities": [
                r"electricity",
                r"water",
                r"internet",
                r"phone",
                r"cable",
                r"sp services",
                r"singtel",
                r"starhub",
                r"electric",
                r"水电费",
            ],
        }

    async def auto_categorize(
        self,
        description: str,
        amount: Optional[Decimal] = None,
        merchant_name: Optional[str] = None,
        payment_method: Optional[PaymentMethod] = None,
        user_id: Optional[str] = None,
    ) -> AutoCategorizationResponse:
        """Auto-categorize a transaction based on various signals"""

        suggestions = []

        # Get all active categories
        categories = await self.category_repo.get_all()
        category_map = {cat.id: cat for cat in categories}

        # 1. Rule-based categorization using merchant patterns
        rule_suggestions = self._categorize_by_rules(
            description, merchant_name, categories
        )
        suggestions.extend(rule_suggestions)

        # 2. Machine learning-based categorization using similar transactions
        if user_id:
            ml_suggestions = await self._categorize_by_similarity(
                user_id, description, amount, merchant_name, categories
            )
            suggestions.extend(ml_suggestions)

        # 3. Keyword-based categorization using category keywords
        keyword_suggestions = self._categorize_by_keywords(
            description, merchant_name, categories
        )
        suggestions.extend(keyword_suggestions)

        # 4. Amount-based heuristics
        amount_suggestions = self._categorize_by_amount(
            amount, payment_method, categories
        )
        suggestions.extend(amount_suggestions)

        # Deduplicate and sort by confidence
        unique_suggestions = {}
        for suggestion in suggestions:
            if suggestion.category_id not in unique_suggestions:
                unique_suggestions[suggestion.category_id] = suggestion
            else:
                # Keep the one with higher confidence
                if (
                    suggestion.confidence
                    > unique_suggestions[suggestion.category_id].confidence
                ):
                    unique_suggestions[suggestion.category_id] = suggestion

        sorted_suggestions = sorted(
            unique_suggestions.values(), key=lambda x: x.confidence, reverse=True
        )[
            :5
        ]  # Top 5 suggestions

        primary_suggestion = sorted_suggestions[0] if sorted_suggestions else None

        response = AutoCategorizationResponse(
            suggestions=sorted_suggestions, primary_suggestion=primary_suggestion
        )

        return response

    def _categorize_by_rules(
        self, description: str, merchant_name: Optional[str], categories: List
    ) -> List[CategorizationSuggestion]:
        """Rule-based categorization using merchant patterns"""

        suggestions = []
        text_to_analyze = f"{description} {merchant_name or ''}".lower()

        category_mapping = {
            "food_dining": "Food & Dining",
            "groceries": "Groceries",
            "transportation": "Transportation",
            "shopping": "Shopping",
            "healthcare": "Healthcare",
            "utilities": "Utilities",
        }

        for pattern_category, patterns in self.merchant_patterns.items():
            for pattern in patterns:
                if re.search(pattern, text_to_analyze, re.IGNORECASE):
                    # Find matching category
                    category_name = category_mapping.get(pattern_category)
                    matching_category = next(
                        (
                            cat
                            for cat in categories
                            if cat.name == category_name
                            and cat.type == TransactionType.EXPENSE
                        ),
                        None,
                    )

                    if matching_category:
                        confidence = 0.8  # High confidence for rule-based matching
                        suggestions.append(
                            CategorizationSuggestion(
                                category_id=matching_category.id,
                                category_name=matching_category.name,
                                confidence=Decimal(str(confidence)),
                                reasons=[f"Matched pattern: {pattern}"],
                            )
                        )
                        break  # Only add one suggestion per pattern category

        return suggestions

    async def _categorize_by_similarity(
        self,
        user_id: str,
        description: str,
        amount: Optional[Decimal],
        merchant_name: Optional[str],
        categories: List,
    ) -> List[CategorizationSuggestion]:
        """ML-based categorization using similar transactions"""

        suggestions = []

        # Find similar transactions
        similar_transactions = await self.transaction_repo.search_similar_transactions(
            user_id=user_id, description=description, amount=amount, limit=5
        )

        if similar_transactions:
            # Count category frequency
            category_counts = {}
            for transaction in similar_transactions:
                category_id = transaction.category_id
                if category_id not in category_counts:
                    category_counts[category_id] = 0
                category_counts[category_id] += 1

            # Create suggestions based on frequency
            total_similar = len(similar_transactions)
            for category_id, count in category_counts.items():
                category = next(
                    (cat for cat in categories if cat.id == category_id), None
                )
                if category:
                    confidence = min(
                        0.9, count / total_similar * 0.7 + 0.2
                    )  # 0.2-0.9 range
                    suggestions.append(
                        CategorizationSuggestion(
                            category_id=category_id,
                            category_name=category.name,
                            confidence=Decimal(str(confidence)),
                            reasons=[f"Similar to {count} previous transactions"],
                        )
                    )

        return suggestions

    def _categorize_by_keywords(
        self, description: str, merchant_name: Optional[str], categories: List
    ) -> List[CategorizationSuggestion]:
        """Keyword-based categorization using category keywords"""

        suggestions = []
        text_to_analyze = f"{description} {merchant_name or ''}".lower()

        for category in categories:
            if category.keywords:
                matches = 0
                matched_keywords = []

                for keyword in category.keywords:
                    if keyword.lower() in text_to_analyze:
                        matches += 1
                        matched_keywords.append(keyword)

                if matches > 0:
                    confidence = min(0.7, matches * 0.2 + 0.3)  # 0.3-0.7 range
                    suggestions.append(
                        CategorizationSuggestion(
                            category_id=category.id,
                            category_name=category.name,
                            confidence=Decimal(str(confidence)),
                            reasons=[
                                f"Matched keywords: {', '.join(matched_keywords)}"
                            ],
                        )
                    )

        return suggestions

    def _categorize_by_amount(
        self,
        amount: Optional[Decimal],
        payment_method: Optional[PaymentMethod],
        categories: List,
    ) -> List[CategorizationSuggestion]:
        """Amount and payment method-based heuristics"""

        suggestions = []

        if not amount:
            return suggestions

        # Amount-based heuristics
        amount_float = float(amount)

        # Small amounts might be food/coffee
        if amount_float < 20:
            food_category = next(
                (
                    cat
                    for cat in categories
                    if "food" in cat.name.lower() or "dining" in cat.name.lower()
                ),
                None,
            )
            if food_category:
                suggestions.append(
                    CategorizationSuggestion(
                        category_id=food_category.id,
                        category_name=food_category.name,
                        confidence=Decimal("0.4"),
                        reasons=["Small amount typical for food/beverages"],
                    )
                )

        # Payment method heuristics
        if payment_method:
            if payment_method in [PaymentMethod.GRAB_PAY, PaymentMethod.WECHAT_PAY]:
                # These are often used for food delivery or transportation
                food_category = next(
                    (cat for cat in categories if "food" in cat.name.lower()), None
                )
                transport_category = next(
                    (cat for cat in categories if "transport" in cat.name.lower()), None
                )

                if food_category:
                    suggestions.append(
                        CategorizationSuggestion(
                            category_id=food_category.id,
                            category_name=food_category.name,
                            confidence=Decimal("0.5"),
                            reasons=[
                                f"Payment method {payment_method.value} often used for food"
                            ],
                        )
                    )

                if transport_category:
                    suggestions.append(
                        CategorizationSuggestion(
                            category_id=transport_category.id,
                            category_name=transport_category.name,
                            confidence=Decimal("0.5"),
                            reasons=[
                                f"Payment method {payment_method.value} often used for transport"
                            ],
                        )
                    )

        return suggestions


class ReminderConflict(Exception):
    """The reminder is no longer on that occurrence: it was recorded or skipped
    (another tap, another device), paused, or stopped."""


class RecurringTransactionService:
    """Service for recurring transaction management"""

    def __init__(
        self,
        recurring_repo: RecurringTransactionRepository,
        transaction_service: TransactionService,
    ):
        self.recurring_repo = recurring_repo
        self.transaction_service = transaction_service

    async def create_recurring_transaction(self, recurring_data: dict, user_id: str):
        """Create a new recurring transaction"""

        # Set initial next occurrence
        recurring_data["next_occurrence"] = recurring_data["start_date"]
        if recurring_data.get("subcategory"):
            recurring_data["subcategory"] = await self.transaction_service._checked_detail(
                recurring_data.get("category_id"), recurring_data["subcategory"]
            )

        recurring = await self.recurring_repo.create(recurring_data, user_id)

        logger.info(
            f"Recurring transaction created: {recurring.id} for user: {user_id}"
        )

        return recurring

    # One run posts at most this many back-dated occurrences per rule, so a rule
    # years behind can't flood the ledger in one go; the next run continues.
    MAX_CATCH_UP = 31

    async def process_due_transactions(
        self, max_date: Optional[date] = None
    ) -> Dict[str, int]:
        """Post every occurrence of every auto-create rule that is due.

        Runs daily from the scheduler (and on demand from the admin endpoint):
        - Past-due occurrences are posted, not skipped. Skipping lost every
          rule's first occurrence (next_occurrence starts at start_date, which
          is usually already past by the next run) and everything due while the
          host was down.
        - Idempotent: an occurrence that already has its transaction is not
          posted again, so a second run the same day, or a crash between posting
          and advancing the rule, never double-posts.
        - Rules without auto_create are reminders: get_due_transactions skips
          them (advancing them here used up their occurrences with nothing
          posted).
        - A rule past its end_date or max_occurrences is deactivated.
        - A failing rule is rolled back and counted, and the rest still run.
        """
        if not max_date:
            max_date = business_today()

        due_recurring = await self.recurring_repo.get_due_transactions(max_date)

        created_count = 0
        failed_count = 0

        # Snapshot first: a rollback after one failing rule expires every loaded
        # row, and reading the next rule's attributes would then fail as well.
        rules = [self._rule_snapshot(r) for r in due_recurring]

        for rule in rules:
            try:
                created_count += await self._post_due_occurrences(rule, max_date)
            except Exception as e:
                await self.recurring_repo.db.rollback()
                logger.error(f"Failed to process recurring transaction {rule['id']}: {e}")
                failed_count += 1

        return {
            "processed": len(due_recurring),
            "created": created_count,
            "failed": failed_count,
        }

    @staticmethod
    def _rule_snapshot(recurring) -> Dict[str, Any]:
        """What posting needs from the ORM row, read once. Scheduling fields are
        re-read under the lock on every iteration instead."""
        return dict(
            id=recurring.id,
            user_id=str(recurring.user_id),
            template=dict(
                type=recurring.type,
                amount=recurring.amount,
                currency=recurring.currency,
                description=recurring.description,
                # TransactionCreate takes these ids as strings; the ORM gives UUIDs.
                category_id=str(recurring.category_id) if recurring.category_id else None,
                subcategory=recurring.subcategory,
                payment_method=recurring.payment_method,
                recurring_transaction_id=str(recurring.id),
                tags=recurring.tags,
                notes=recurring.notes,
            ),
            split=dict(
                connection_id=recurring.split_connection_id,
                method=recurring.split_method or "equal",
                my_percent=recurring.split_my_percent,
                my_amount=recurring.split_my_amount,
            ) if recurring.split_connection_id else None,
        )

    async def _post_due_occurrences(self, rule: Dict[str, Any], max_date: date) -> int:
        """Post this rule's occurrences up to max_date; returns how many were new.

        Every iteration re-reads the rule under a row lock and works only from
        those values: another run (the scheduler vs the admin endpoint) may
        have posted, advanced or paused it, and the user may have edited it.
        """
        rule_id, user_id = rule["id"], rule["user_id"]
        transaction_template = rule["template"]

        posted = 0
        finished = False
        for _ in range(self.MAX_CATCH_UP):
            row = await self.recurring_repo.lock_rule(rule_id)
            if row is None or not row.is_active or row.is_paused:
                break  # another run holds it, or the user paused/removed it
            occurrence, count = row.next_occurrence, row.occurrence_count or 0
            # Read now: a failed split below rolls back, which expires `row`.
            frequency, interval = row.frequency, row.interval
            anchor_day = row.start_date.day if row.start_date else None
            finished = bool((row.end_date and occurrence > row.end_date)
                            or (row.max_occurrences and count >= row.max_occurrences))
            if finished or occurrence > max_date:
                break

            if not await self.recurring_repo.has_posted(rule_id, occurrence):
                created = await self.transaction_service.create_transaction(
                    TransactionCreate(**transaction_template, transaction_date=occurrence),
                    user_id,
                )
                posted += 1
                if rule.get("split"):
                    await self._split_occurrence(rule, created["transaction"].id)

            # Posting committed and released the lock, so advance only if the
            # rule still sits on this occurrence; otherwise another run already
            # counted it and we stop rather than count it twice.
            next_date = self._calculate_next_occurrence(occurrence, frequency, interval, anchor_day)
            if not await self.recurring_repo.update_next_occurrence(
                rule_id, next_date, expected_current=occurrence
            ):
                break

        # Every exit above but `finished` can leave the row lock held (nothing
        # committed since lock_rule); release it so a concurrent run isn't
        # skipped. Commit, not rollback: nothing is pending, and a rollback would
        # expire every loaded row, the caller's included.
        if not finished:
            await self.recurring_repo.db.commit()

        # Only retire on what a locked read showed, never on the snapshot.
        if finished:
            try:
                await self.recurring_repo.deactivate(rule_id)
            except Exception as e:  # posted rows are committed; retire it next run
                await self.recurring_repo.db.rollback()
                logger.error(f"Could not retire finished recurring rule {rule_id}: {e}")
        return posted

    async def _split_occurrence(self, rule: Dict[str, Any], transaction_id) -> None:
        """Split an occurrence just posted, as "Split with partner" would. If it
        can't be (the partner turned splitting off, or too many bills wait for
        them), it stays an ordinary expense of the payer's: posting the bill
        matters more than splitting it, and they can still split it by hand."""
        from fastapi import HTTPException

        from app.modules.peers.schemas import SplitFromTransaction
        from app.modules.peers.splits import SplitService

        split = rule["split"]
        try:
            await SplitService(self.recurring_repo.db).split_transaction(
                uuid.UUID(rule["user_id"]),
                SplitFromTransaction(
                    transaction_id=transaction_id, connection_id=split["connection_id"],
                    method=split["method"], my_percent=split["my_percent"], my_amount=split["my_amount"],
                ),
            )
        except HTTPException as e:
            await self.recurring_repo.db.rollback()
            logger.warning(f"Recurring rule {rule['id']}: occurrence {transaction_id} not split: {e.detail}")
        except Exception:
            # Anything else: the expense is already posted, so let the rule move
            # on (a retry would skip the posted occurrence anyway) and say why.
            await self.recurring_repo.db.rollback()
            logger.exception(f"Recurring rule {rule['id']}: splitting occurrence {transaction_id} failed")

    @staticmethod
    def _calculate_next_occurrence(
        current_date: date, frequency: RecurringFrequency, interval: int,
        anchor_day: Optional[int] = None,
    ) -> date:
        """Calculate the next occurrence date.

        anchor_day is the day of month the rule is for (its start date's day).
        Without it a bill due on the 31st, clamped to the 28th in February,
        stayed on the 28th for good: each step started from the clamped date.
        """

        if frequency == RecurringFrequency.DAILY:
            return current_date + timedelta(days=interval)
        elif frequency == RecurringFrequency.WEEKLY:
            return current_date + timedelta(weeks=interval)
        elif frequency == RecurringFrequency.MONTHLY:
            # Handle month boundaries properly
            year = current_date.year
            month = current_date.month + interval

            while month > 12:
                year += 1
                month -= 12

            # Handle day overflow (e.g., Jan 31 -> Feb 28/29), back to the
            # anchor day once the month allows it again (Feb 28 -> Mar 31).
            day = min(anchor_day or current_date.day, RecurringTransactionService._get_days_in_month(year, month))

            return date(year, month, day)
        elif frequency == RecurringFrequency.QUARTERLY:
            return RecurringTransactionService._calculate_next_occurrence(
                current_date, RecurringFrequency.MONTHLY, interval * 3, anchor_day
            )
        elif frequency == RecurringFrequency.YEARLY:
            # 29 Feb has no date in most years: clamp, as months do.
            year = current_date.year + interval
            day = min(anchor_day or current_date.day,
                      RecurringTransactionService._get_days_in_month(year, current_date.month))
            return date(year, current_date.month, day)
        else:
            return current_date + timedelta(days=1)  # Fallback

    @staticmethod
    def _get_days_in_month(year: int, month: int) -> int:
        """Get number of days in a month"""
        if month == 2:
            return (
                29 if (year % 4 == 0 and year % 100 != 0) or (year % 400 == 0) else 28
            )
        elif month in [4, 6, 9, 11]:
            return 30
        else:
            return 31

    async def update_recurring_transaction(
        self, recurring_id: str, user_id: str, update_data: RecurringTransactionUpdate
    ):
        """Update a recurring transaction"""
        data = update_data.model_dump(exclude_unset=True)

        if "subcategory" in data or "category_id" in data:
            current = await self.recurring_repo.get_by_id(recurring_id, user_id)
            if current is None:
                return None
            detail = data.get("subcategory", current.subcategory)
            category_id = data.get("category_id") or str(current.category_id)
            data["subcategory"] = (
                await self.transaction_service._checked_detail(category_id, detail) if detail else None
            )

        if data.get("next_occurrence") or data.get("start_date") or "frequency" in data or "interval" in data:
            recurring = await self.recurring_repo.get_by_id(recurring_id, user_id)
            if recurring is None:
                return None
            if data.get("next_occurrence"):
                # Only a reminder: nothing posts it, so an earlier date just shows
                # it as due. A rule that posts itself would backfill every date.
                if recurring.auto_create or recurring.split_connection_id is not None:
                    raise ValueError("Only a bill you record yourself can move its next date")
                end = data.get("end_date", recurring.end_date)
                if end and data["next_occurrence"] > end:
                    raise ValueError("The next date is after the bill ends")
            elif recurring.occurrence_count == 0:
                # Before the first occurrence, the next one follows the start.
                data["next_occurrence"] = data.get("start_date") or recurring.start_date
            else:
                data.pop("next_occurrence", None)

        recurring = await self.recurring_repo.update(recurring_id, user_id, data)

        if recurring:
            logger.info(
                f"Recurring transaction updated: {recurring_id} by user: {user_id}"
            )

        return recurring

    # ------------------------------------------------------------------
    # Reminders: rules without auto_create. Nothing posts them; the user
    # records each occurrence (adjusting the amount) or skips it.
    # ------------------------------------------------------------------

    async def due_reminders(self, user_id: str, until: Optional[date] = None):
        """Reminder rules due by `until` (default: the end of this month)."""
        if until is None:
            today = business_today()
            until = date(today.year, today.month, self._get_days_in_month(today.year, today.month))
        return await self.recurring_repo.get_due_reminders(user_id, until)

    async def _claim(self, recurring_id: str, user_id: str, occurrence: date):
        """Advance a reminder past `occurrence`, the one the user saw. The
        conditional update is the claim: a second tap or device finds the rule
        moved on and gets ReminderConflict, so one occurrence records once.

        Returns what the caller needs, read before the update (which may sync
        the loaded row), or None when the rule isn't the user's.
        """
        rule = await self.recurring_repo.get_by_id(recurring_id, user_id)
        if rule is None:
            return None
        if (not rule.is_active or rule.is_paused or rule.auto_create
                or rule.split_connection_id is not None or rule.next_occurrence != occurrence):
            raise ReminderConflict()
        claimed = dict(
            id=rule.id,
            template=self._rule_snapshot(rule)["template"],
            count=(rule.occurrence_count or 0) + 1,
            next_date=self._calculate_next_occurrence(
                occurrence, rule.frequency, rule.interval or 1,
                rule.start_date.day if rule.start_date else None,
            ),
            end_date=rule.end_date,
            max_occurrences=rule.max_occurrences,
        )
        if not await self.recurring_repo.update_next_occurrence(
            claimed["id"], claimed["next_date"], expected_current=occurrence, reminder_only=True
        ):
            raise ReminderConflict()
        return claimed

    async def _retire_if_finished(self, claimed: Dict[str, Any]) -> None:
        """Stop a rule once the occurrence just handled was its last."""
        if (claimed["end_date"] and claimed["next_date"] > claimed["end_date"]) or (
            claimed["max_occurrences"] and claimed["count"] >= claimed["max_occurrences"]
        ):
            await self.recurring_repo.deactivate(claimed["id"])

    async def confirm_reminder(
        self, recurring_id: str, user_id: str, occurrence: date,
        amount: Optional[Decimal] = None, transaction_date: Optional[date] = None,
    ):
        """Record one occurrence of a reminder as a transaction.

        `amount` (default: the rule's) also becomes the rule's amount, so a bill
        that varies is prefilled with what it last was. Returns the new
        transaction's id, or None when the rule isn't the user's.
        """
        # The claim commits before the create. A process that dies between the
        # two loses this occurrence (the bill moves on, unrecorded); the user
        # still sees the next one, which beats ever recording one twice.
        claimed = await self._claim(recurring_id, user_id, occurrence)
        if claimed is None:
            return None
        template = dict(claimed["template"])
        if amount is not None:
            template["amount"] = amount
        try:
            created = await self.transaction_service.create_transaction(
                TransactionCreate(**template, transaction_date=transaction_date or occurrence),
                user_id,
            )
        except Exception:
            await self.recurring_repo.db.rollback()
            try:
                await self.recurring_repo.undo_advance(claimed["id"], occurrence, claimed["next_date"])
            except Exception:
                # Report the failure that broke the record, not the undo's.
                logger.exception(f"Could not put reminder {recurring_id} back on {occurrence}")
            raise
        # Read now: a rollback below would expire the row.
        transaction_id = str(created["transaction"].id)
        # The bill is recorded; what follows is bookkeeping on the rule. A
        # failure there must not turn a saved bill into an error the user
        # retries (and gets "already recorded" for).
        try:
            if amount is not None and amount != claimed["template"]["amount"]:
                await self.recurring_repo.update(str(claimed["id"]), user_id, {"amount": amount})
            await self._retire_if_finished(claimed)
        except Exception:
            await self.recurring_repo.db.rollback()
            logger.exception(f"Recorded reminder {recurring_id} but could not update the rule")
        return transaction_id

    async def skip_reminder(self, recurring_id: str, user_id: str, occurrence: date) -> bool:
        """Move a reminder past `occurrence` without recording anything."""
        claimed = await self._claim(recurring_id, user_id, occurrence)
        if claimed is None:
            return False
        try:
            await self._retire_if_finished(claimed)
        except Exception:
            await self.recurring_repo.db.rollback()
            logger.exception(f"Skipped reminder {recurring_id} but could not retire the rule")
        return True

    # How far back suggestions look, and how many months a bill must show up in.
    SUGGEST_MONTHS = 6
    SUGGEST_MIN_MONTHS = 3
    # A favourite restaurant once a month is a habit, not a bill.
    SUGGEST_SKIP_CATEGORIES = frozenset({"dining", "groceries"})

    async def suggestions(self, user_id: str) -> List[Dict[str, Any]]:
        """Expenses that look like a bill: the same description in at least three
        of the last six months, about once a month, seen in the last two months,
        and not already a rule. Frequent spending (fuel, groceries) shows up
        several times a month and is left out."""
        from dateutil.relativedelta import relativedelta

        today = business_today()
        since = (today.replace(day=1) - relativedelta(months=self.SUGGEST_MONTHS - 1))
        recent = today.replace(day=1) - relativedelta(months=1)
        rows = await self.recurring_repo.plain_expenses_since(user_id, since)
        ruled = {
            (r.description or "").strip().lower()
            # Removed ones too: removing a bill says it isn't one to suggest.
            for r in await self.recurring_repo.get_all_by_user(user_id)
        }

        groups: Dict[str, list] = {}
        for row in rows:
            key = (row.description or "").strip().lower()
            if (row.category_name or "").strip().lower() in self.SUGGEST_SKIP_CATEGORIES:
                continue
            if key and key not in ruled:
                groups.setdefault(key, []).append(row)

        out = []
        for items in groups.values():
            months = {(r.transaction_date.year, r.transaction_date.month) for r in items}
            last = items[-1]  # rows come oldest first
            if (len(months) < self.SUGGEST_MIN_MONTHS
                    or len(items) > len(months) + 1
                    or last.transaction_date < recent):
                continue
            out.append({
                "description": last.description.strip(),
                "category_id": str(last.category_id),
                "category": last.category_name,
                "subcategory": last.subcategory,
                "amount": last.amount,
                "currency": last.currency or "TWD",
                "payment_method": last.payment_method,
                "day_of_month": last.transaction_date.day,
                "months_seen": len(months),
                "last_date": last.transaction_date,
            })
        out.sort(key=lambda s: (-s["months_seen"], s["description"]))
        return out[:10]

    async def delete_recurring_transaction(
        self, recurring_id: str, user_id: str
    ) -> bool:
        """Delete a recurring transaction"""
        success = await self.recurring_repo.delete(recurring_id, user_id)

        if success:
            logger.info(
                f"Recurring transaction deleted: {recurring_id} by user: {user_id}"
            )

        return success
