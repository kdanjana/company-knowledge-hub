from django.contrib import admin

from .models import KBChunk, KBDocument


@admin.register(KBDocument)
class KBDocumentAdmin(admin.ModelAdmin):
    # list_display also had "effective_date" (not used)
    list_display = ("path", "title", "version", "status", "owner", "departments")
    list_filter = ("status",)


@admin.register(KBChunk)
class KBChunkAdmin(admin.ModelAdmin):
    list_display = ("id", "document", "position", "heading_path")
    list_filter = ("document",)
    exclude = ("embedding",)
