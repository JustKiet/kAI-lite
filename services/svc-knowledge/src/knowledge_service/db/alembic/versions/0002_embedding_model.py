"""Record which embedding model produced each chunk's vector.

Vectors from different models live in different spaces, so search over a mix
is meaningless. Existing rows get NULL ("unknown"), which `make reindex`
treats as stale.

Revision ID: 0002_embedding_model
Revises: 0001_initial
"""

import sqlalchemy as sa
from alembic import op

revision = "0002_embedding_model"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("document_chunks", sa.Column("embedding_model", sa.String(length=128), nullable=True))
    op.create_index("ix_document_chunks_embedding_model", "document_chunks", ["embedding_model"])


def downgrade() -> None:
    op.drop_index("ix_document_chunks_embedding_model", table_name="document_chunks")
    op.drop_column("document_chunks", "embedding_model")
