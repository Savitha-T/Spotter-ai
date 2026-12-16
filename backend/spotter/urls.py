from django.contrib import admin
from django.urls import path
from api.views import PlanRouteView

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/routes/", PlanRouteView.as_view()),
]
